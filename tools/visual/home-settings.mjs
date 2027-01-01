import assert from "node:assert/strict";
import { suite } from "./checks.mjs";

const { check, run } = suite(new URL("../../app/dist/index.html", import.meta.url).href);

// Runs in the page before Skydocked starts, so it can use nothing from this file.
// Documents live in sessionStorage, so loading the page again plays a restart of the app.
function desktop(options) {
  const callbacks = [];
  const calls = [];
  const user = { id: "owner", email: "owner@skydocked.test" };
  const stored = (key, fallback) => sessionStorage.getItem(key) ?? fallback;
  const failure = () => stored("fail", "");
  const revision = () => Number(stored("revision", options.empty ? "0" : "4"));
  const profile = (bots) => ({ revision: revision(), byBot: Object.fromEntries(bots.map(({ id }) => [id, "chat"])), botByRoutine: {}, bots });
  const ada = { id: "ada", name: "Ada", profile: null, selection: null, instructions: "" };
  const documents = () => ({
    onboarding_completed: JSON.stringify({ version: 1, value: true }),
    ...Object.fromEntries(Object.keys(sessionStorage).filter((key) => key.startsWith("doc:")).map((key) => [key.slice(4), sessionStorage.getItem(key)])),
  });
  const answers = {
    home_vault: ({ input }) => {
      if (input.action === "status") return { initialized: true };
      if (input.action === "unlock") return { session: "test-grant" };
      if (failure()) throw failure();
      return { entries: [], presets: [] };
    },
    home_capabilities: () => options.capabilities,
    box_overview: () => options.hosts ?? [],
    discover_box_hosts: () => [],
    box_placement: () => ({ defaultBox: null, assignments: [], privateBoxes: [] }),
    byo_clouds: () => [],
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    home_status: () => options.connected
      ? { kind: "home", server: "https://skydocked.test", account: user }
      : { kind: "local", ...(options.cloudUrl && { cloudUrl: options.cloudUrl }) },
    home_profile: () => { if (failure()) throw failure(); return profile(options.empty ? [] : [ada]); },
    home_revision: () => { if (failure()) throw failure(); return revision(); },
    save_home_profile: ({ revision: base, bots }) => {
      if (failure()) throw failure();
      if (!options.saves) throw "Bots changed on another device.";
      sessionStorage.setItem("revision", String(base + 1));
      return { ...profile(bots.map(({ profile: _, ...bot }) => ({ ...bot, profile: null }))), revision: base + 1 };
    },
    home_login: () => {
      if (options.loginError) throw options.loginError;
    },
    home_move_follow_ups: ({ cancel }) => {
      let messages = JSON.parse(stored("queue", "[]"));
      if (cancel) {
        const matches = ({ position, revision }) => position === cancel.position && revision === cancel.revision;
        if (!messages.some(matches)) throw "This queued message changed. Refresh the list to review it again.";
        messages = messages.filter((message) => !matches(message));
        if (messages.length) sessionStorage.setItem("queue", JSON.stringify(messages));
        else sessionStorage.removeItem("queue");
      }
      return { messages };
    },
    save_document: ({ key, text }) => {
      if (key === "skydocked" && sessionStorage.getItem("disk-offline")) throw "The disk is unavailable.";
      sessionStorage.setItem("doc:" + key, text);
    },
    load_documents: documents,
    cloud_view: () => options.cloud ?? { state: "signed_out" },
    act_on_cloud: () => options.cloud ?? { state: "signed_out" },
    desktop_status: () => ({ agentd: { state: "connected", url: "https://skydocked.test" }, shortcut: { state: "off" } }),
    follow: ({ updates }) => callbacks[updates.id]({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
    follow_routines: ({ updates }) => {
      if (!options.routine) return;
      let index = 0;
      globalThis.publishRoutineRuns = (runs) => callbacks[updates.id]({ index: index++, message: { routines: [options.routine], runs } });
      globalThis.publishRoutineRuns([]);
    },
    update_routine: () => { throw "This routine changed on another device. Reopen it to see the latest version."; },
    provider_overview: () => {
      if (failure()) throw failure();
      return options.overview ?? { configured: { provider: "fake" }, cli: [] };
    },
    list_dictionary: () => [],
    connector_overview: () => ({ connectors: [] }),
    get_permissions: () => ({ mode: "auto", askFirst: [], neverAsk: [], neverAllow: [], computer: "auto", groups: {}, routeThroughComputer: false, routeActive: false, certs: [], cloud: false }),
  };
  Object.assign(globalThis, {
    isTauri: true, calls,
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (callback) => callbacks.push(callback) - 1,
      unregisterCallback() {},
      invoke: async (command, args, request) => {
        calls.push({ command, args, account: request?.headers?.["x-skydocked-account"] });
        if (options.down && ["box_overview", "byo_clouds", "cloud_view", "get_permissions"].includes(command)) throw options.down;
        return answers[command]?.(args) ?? null;
      },
    },
  });
}

async function launch(t, connected, options = {}) {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: `(${desktop})(${JSON.stringify({ connected, ...options })})` });
  await t.open(t.url);
  await t.until(options.empty ? 'document.querySelector(".home-empty .is-solid")' : 'document.querySelector("#sidebar [data-bot]")');
}

check("opening an empty account leaves the move available until the first explicit save", async (t) => {
  await launch(t, true, { empty: true, saves: true });
  await t.see(".home-empty", "Move this installation");
  assert.equal(await t.evaluate("calls.some(c => c.command === 'save_home_profile')"), false);
  await t.click(".home-empty .is-solid");
  await t.click(".dialog-create [name=name]");
  await t.type("Rook");
  await t.click(".dialog-create [type=submit]");
  await t.see("#sidebar", "Rook");
  assert.deepEqual(await t.evaluate("calls.filter(c => c.command === 'save_home_profile').map(c => [c.args.revision, c.args.bots[0].name])"), [[0, "Rook"]]);
}, { query: "theme=dark" });

const openSettings = (t, page) => t.key(",", { ctrl: true }).then(() => t.click(`[data-page="${page}"]`));
const openHomeSignIn = (t) => openSettings(t, "account").then(() => t.click('[data-action="open-home"]'));

check("Home Vault keeps a draft on transient failure and dismisses it on revocation", async (t) => {
  await launch(t, true, { capabilities: { deployment: "private", vault: true } });
  await t.evaluate(`{
    const schedule = window.setInterval;
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 15000) window.refreshVault = fn;
      return schedule(fn, ms, ...args);
    };
  }`);
  await openSettings(t, "vault");
  await t.see(".home-unlock", "Unlock Home Vault");
  await t.click(".home-unlock [name=passphrase]");
  await t.type("disposable only");
  await t.click(".home-unlock [type=submit]");
  await t.until('document.querySelector("[data-action=add-entry]:enabled")');
  await t.click("[data-action=add-entry]:enabled");
  await t.click(".vault-menu [role=menuitem]");
  await t.click(".vault-form [name=password]");
  await t.type("synthetic");
  await t.evaluate('sessionStorage.setItem("fail", "Temporary outage"); refreshVault()');
  await t.until('document.querySelector(".vault-trouble")');
  assert.equal(await t.evaluate('document.querySelector(".vault-form [name=password]").value'), "synthetic");
  await t.evaluate('sessionStorage.setItem("fail", "Home Vault is locked."); refreshVault()');
  await t.see(".home-unlock", "Unlock Home Vault");
  await t.until('!document.querySelector(".vault-form")');
}, { query: "theme=dark" });

check("a local schedule warns about sleep and offers a paused test before creation", async (t) => {
  await launch(t, false);
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  await t.see(".dialog-routine", "Sleep or shutdown stops local checks");
  await t.see(".dialog-routine", "Provider: fake");
  await t.click(".dialog-routine [name=startPaused]");
  await t.click(".dialog-routine [name=title]");
  await t.type("Morning check");
  await t.click(".dialog-routine [type=submit]");
  await t.until("calls.some(c => c.command === 'create_routine' && c.args.routine.paused === true)");
}, { query: "theme=dark" });

check("an open routine rechecks Home on focus and keeps the last successful check through an outage", async (t) => {
  await launch(t, true);
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  const status = ".dialog-routine .routine-host [role=status]";
  await t.see(status, "Connected · Last host check");
  const before = await t.evaluate(`document.querySelector('${status}').innerText`);
  await t.evaluate("sessionStorage.setItem('fail', 'Skydocked Home is offline.'); window.dispatchEvent(new Event('focus'))");
  await t.see(status, "Details may be stale");
  await t.see(status, before.slice(before.indexOf("Last host check")));
  await t.evaluate("sessionStorage.removeItem('fail'); window.dispatchEvent(new Event('online'))");
  await t.see(status, "Connected · Last host check");
}, { query: "theme=dark" });

check("event routines move paused and offer a timed schedule instead of a disconnected trigger", async (t) => {
  const schedule = { kind: "event", source: { kind: "webhook", signing: "standard" }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 10 };
  const routine = { id: "alert", botId: "ada", title: "Review the alert", prompt: "Review the alert", paused: true, schedule };
  await launch(t, true, { routine });
  await t.reveal('[data-routine="alert"]');
  await t.see('[data-routine="alert"]', "Paused");
  assert.equal(await t.evaluate("document.querySelectorAll('[data-action=toggle-routine]').length"), 0);
  await t.reveal('[data-action="open-routines"]');
  await t.act("open-routines");
  await t.see(".routine-paused", "Event triggers stay on the original computer");
  assert.equal(await t.evaluate("document.querySelectorAll('[data-action=pause-routine]').length"), 0);
  await t.act("edit-this-routine");
  await t.see(".dialog-routine", "Keep paused");
  await t.click('.dialog-routine [value="schedule"]');
  await t.see(".dialog-routine", "Resume");
  await t.click(".dialog-routine [name=title]");
  await t.key("a", { ctrl: true });
  await t.type("   ");
  await t.click(".dialog-routine [type=submit]");
  await t.see(".dialog-routine [role=alert]", "Enter a routine title.");
  assert.ok(await t.evaluate("document.querySelector('.dialog-routine [value=schedule]').checked"));
  assert.equal(await t.evaluate("calls.some(c => c.command === 'update_routine')"), false);
  await t.key("Escape");
  await t.gone(".dialog-routine");
  await t.act("new-routine");
  await t.see(".dialog-routine", "New routine");
  await t.see(".dialog-routine", "owner@skydocked.test");
  await t.see(".dialog-routine", "Hosting charges may apply");
  await t.see(".dialog-routine", "Provider: fake");
  await t.see(".dialog-routine", "Check iPhone pairing");
  assert.equal(await t.evaluate("document.querySelectorAll('.dialog-routine[open]:not(.is-closing) [value=event]').length"), 0);
  assert.equal(await t.evaluate("calls.some(c => c.command === 'google_overview')"), false);
}, { query: "theme=dark" });

check("a refused edit stays in the routine form with an explanation", async (t) => {
  const updatedAt = "2026-12-01T09:00:00.000Z";
  const routine = { id: "brief", botId: "ada", title: "Weekly", prompt: "Weekly", paused: false, updatedAt, schedule: { kind: "interval", everySeconds: 3600 } };
  await launch(t, true, { routine });
  await t.reveal('[data-action="edit-routine"]');
  await t.act("edit-routine");
  await t.click(".dialog-routine [name=title]");
  await t.key("a", { ctrl: true });
  await t.type("My local edit");
  await t.click(".dialog-routine [type=submit]");
  await t.see(".dialog-routine [role=alert]", "Not saved. This routine changed on another device");
  assert.equal(await t.evaluate("document.querySelector('.dialog-routine [name=title]').value"), "My local edit");
  assert.equal(await t.evaluate("calls.find(c => c.command === 'update_routine').args.change.baseUpdatedAt"), updatedAt);
}, { query: "theme=dark" });

check("desktop change-only alerts keep the first result, approval, failure and recovery", async (t) => {
  const routine = { id: "brief", botId: "ada", title: "Weekly", prompt: "Weekly", changeAlerts: true, paused: false, schedule: { kind: "interval", everySeconds: 3600 } };
  await launch(t, true, { routine });
  await t.until("typeof publishRoutineRuns === 'function'");
  const runs = [
    ["first", "completed", "first"], ["repeat", "completed", "first"], ["decision", "waiting_approval"],
    ["failed", "failed"], ["recovered", "completed", "recovered"], ["repeated-recovery", "completed", "recovered"],
  ].map(([sessionId, outcome, alertGeneration], index) => ({
    id: sessionId, sessionId, outcome, alertGeneration, routineId: routine.id, trigger: "schedule", reply: "", reason: "",
    startedAt: new Date(Date.UTC(2026, 11, 1, index)).toISOString(),
  })).reverse();
  await t.evaluate(`publishRoutineRuns(${JSON.stringify(runs)})`);
  await t.until("calls.filter(c => c.command === 'notify').length >= 4");
  assert.deepEqual(await t.evaluate("calls.filter(c => c.command === 'notify').map(c => c.args.notice.threadId)"), ["first", "decision", "failed", "recovered"]);
  await t.reveal('[data-action="open-routines"]');
  await t.act("open-routines");
  assert.equal(await t.evaluate("document.querySelectorAll('.dialog-routines [data-run]').length"), runs.length);
}, { query: "theme=dark" });

for (const move of [false, true]) {
  check(move ? "move sends bots after consent" : "joining a home keeps local bots private", async (t) => {
    await launch(t, false);
    await t.key(",", { ctrl: true });
    await t.click('[data-page="account"]');
    await t.click('[data-action="open-home"]');
    await t.see(".home-settings", "Sign in");
    assert.equal(await t.evaluate("document.querySelector('[name=move]').checked"), false);
    if (move) {
      await t.click("[name=move]");
      await t.see(".home-settings", "provider secrets stay here");
      await t.see(".home-settings", "Event routines arrive paused");
    }
    assert.ok(await t.evaluate("document.querySelector('.settings-page').scrollWidth <= document.querySelector('.settings-page').clientWidth"));
    for (const [name, value] of [["server", "https://skydocked.test"], ["email", "owner@skydocked.test"], ["password", "test-password"]]) {
      await t.click(`[name=${name}]`);
      await t.type(value);
    }
    await t.click('.home-settings [type="submit"]');
    await t.until("calls.some(c => c.command === 'home_switch')");
    const calls = await t.evaluate("calls.filter(c => ['save_document','home_login','home_switch'].includes(c.command))");
    assert.equal(await t.evaluate("document.querySelector('.home-progress').innerText"), "Opening your bots…");
    assert.deepEqual([...new Set(await t.evaluate("calls.filter(c => c.account !== undefined).map(c => c.account)"))], ["0"]);
    assert.deepEqual(calls.slice(-3).map(({ command }) => command), ["save_document", "home_login", "home_switch"]);
    const { bots, ...login } = calls.at(-2).args;
    assert.deepEqual(login, { server: "https://skydocked.test", email: "owner@skydocked.test", password: "test-password", move });
    assert.deepEqual(bots.map(({ id }) => id), move ? ["chief-of-staff"] : []);
    assert.doesNotMatch(JSON.stringify(calls.filter((c) => c.command === "save_document")), /test-password/);
    assert.equal(await t.evaluate("document.querySelector('[name=password]').value"), "");
  }, { query: "theme=dark", width: move ? 420 : 1100, height: 820 });
}

check("move reviews, refreshes and cancels queued messages without automatically retrying", async (t) => {
  await launch(t, false, { cloudUrl: "https://cloud.skydocked.test/" });
  await openHomeSignIn(t);
  const queue = [
    { sessionId: "old-chat", id: "same", position: "1", revision: "obsolete", text: "Hidden message" },
    { sessionId: "new-chat", id: "same", position: "2", revision: "new", text: "Reachable message" },
  ];
  const storeQueue = (items) => t.evaluate(`sessionStorage.setItem("queue", ${JSON.stringify(JSON.stringify(items))})`);
  const button = (name) => t.mark(`[...document.querySelectorAll(".home-settings button:not(:disabled)")].find((el) => el.innerText === ${JSON.stringify(name)})`);
  const enter = async (name, value) => {
    await t.click(`[name=${name}]`);
    await t.type(value);
  };
  await storeQueue(queue);
  await t.click("[name=move]");
  await button("Review queued messages");
  await t.see(".home-move-review", "Hidden message");
  await button("Cancel queued message");
  await button("Keep message");
  await button("Back to move");
  assert.equal(await t.evaluate("calls.some(c => c.args?.cancel)"), false);

  await enter("email", "owner@skydocked.test");
  await enter("password", "test-password");
  await t.click('.home-settings [type="submit"]');
  await t.see(".home-move-review", "Hidden message");
  assert.equal(await t.evaluate("calls.some(c => c.command === 'home_login')"), false);
  assert.equal(await t.evaluate("document.querySelector('[name=password]').value"), "");
  assert.ok(await t.evaluate(notScrolling));
  await button("Cancel queued message");
  await storeQueue([{ ...queue[0], revision: "edited", text: "Edited hidden message" }, queue[1]]);
  await button("Confirm cancellation");
  await t.see(".home-move-review [role=alert]", "This queued message changed");
  await button("Refresh list");
  await t.see(".home-move-review", "Edited hidden message");

  await button("Cancel queued message");
  await button("Confirm cancellation");
  await t.see(".home-move-review", "Reachable message");
  await t.until("!document.querySelector('.home-move-review').innerText.includes('Edited hidden message')");
  await button("Cancel queued message");
  await button("Confirm cancellation");
  await t.see(".home-move-review", "No queued messages");
  await button("Back to move");
  assert.deepEqual(await t.evaluate("calls.filter(c => c.args?.cancel).map(c => c.args.cancel)"), [
    { position: "1", revision: "obsolete" },
    { position: "1", revision: "edited" },
    { position: "2", revision: "new" },
  ]);
  assert.equal(await t.evaluate("calls.filter(c => c.command === 'home_login').length"), 0);
  assert.equal(await t.evaluate("calls.some(c => c.command === 'home_switch')"), false);
  await enter("password", "test-password");
  await t.click('.home-settings [type="submit"]');
  await t.until("calls.some(c => c.command === 'home_switch')");
  assert.equal(await t.evaluate("calls.filter(c => c.command === 'home_login').length"), 1);
}, { query: "theme=dark", width: 420, height: 820 });

check("a rejected edit offers the saved home and supports signing out", async (t) => {
  await launch(t, true);
  await t.click('#sidebar [data-bot="ada"]', "right");
  await t.pick("Pin");
  await t.see(".home-notice", "Bots changed on another device");
  await t.click(".home-notice button");
  await t.see(".home-settings", "owner@skydocked.test");
  await t.mark("[...document.querySelectorAll('.home-settings button')].find(el => el.innerText === 'Reload saved bots')");
  await t.click(".dialog-small[open] [type=submit]");
  await t.see(".home-settings", "Bots saved to Skydocked Home");
  await t.gone(".home-notice");
  await t.click(".home-settings button");
  await t.click(".dialog-small[open] [type=submit]");
  await t.until("calls.some(c => c.command === 'home_switch')");
  assert.deepEqual(await t.evaluate("calls.filter(c => ['home_logout','home_switch'].includes(c.command)).map(c => c.command)"), ["home_logout", "home_switch"]);
}, { query: "theme=dark" });


const notScrolling = "document.querySelector('.settings-page').scrollWidth <= document.querySelector('.settings-page').clientWidth";

check("a managed Skydocked Cloud asks for the email and password only", async (t) => {
  await launch(t, false, { cloudUrl: "https://cloud.skydocked.test/", loginError: "Skydocked Home needs a Skydocked Cloud plan." });
  await t.key(",", { ctrl: true });
  assert.deepEqual(await t.evaluate("[...document.querySelectorAll('.settings-nav [data-page]')].map((el) => el.dataset.page).filter((id) => ['account', 'cloud', 'home', 'boxes', 'byo-cloud'].includes(id))"), ["account", "boxes"]);
  await t.click('[data-page="account"]');
  await t.click('[data-action="open-home"]');
  await t.see(".home-settings", "cloud.skydocked.test");
  await t.see(".home-settings", "needs a Skydocked Cloud plan and runs on one box");
  assert.equal(await t.evaluate("document.querySelector('[name=server]')"), null);
  assert.ok(await t.evaluate(notScrolling));
  await t.click("[name=move]");
  for (const [name, value] of [["email", "owner@skydocked.test"], ["password", "test-password"]]) {
    await t.click(`[name=${name}]`);
    await t.type(value);
  }
  await t.click('.home-settings [type="submit"]');
  await t.see(".home-settings", "Skydocked Home needs a Skydocked Cloud plan.");
  const login = await t.evaluate("calls.find((c) => c.command === 'home_login').args");
  assert.deepEqual({ ...login, bots: undefined }, { server: "https://cloud.skydocked.test", email: "owner@skydocked.test", password: "test-password", move: true, bots: undefined });
  // The native message stands alone. Nothing is added to tell the person how to try again.
  assert.equal(await t.evaluate("document.querySelector('.home-settings > [role=alert]').innerText"), "Skydocked Home needs a Skydocked Cloud plan.");
  assert.equal(await t.evaluate("calls.some((c) => c.command === 'home_switch')"), false);
}, { query: "theme=dark", width: 420, height: 820 });

check("Home Boxes identifies the server and keeps loopback desktop links on it", async (t) => {
  const hosts = [{ name: "lab", address: "local", platform: "vb", status: { state: "ready", engine: "VirtualBox", hasImage: true }, boxes: [{ name: "research", state: "running" }] }];
  await launch(t, true, { capabilities: { deployment: "private", boxes: true, byoBoxes: true }, hosts });
  await openSettings(t, "boxes");
  await t.see(".box-platforms", "Detected on the Home server");
  await t.see(".box-details", "Home cannot forward those links");
  assert.equal(await t.evaluate("document.querySelector('[data-connect=research]').disabled"), true);
  await t.act("add-host");
  await t.see(".box-form", "enter an SSH address reachable from Home");
}, { query: "theme=dark" });

for (const deployment of ["managed", "private"]) {
  check(`Home Boxes skips unavailable operations on ${deployment} Home`, async (t) => {
    const managed = deployment === "managed";
    await launch(t, true, { capabilities: { deployment, boxes: false, byoBoxes: managed } });
    await openSettings(t, "boxes");
    await t.see(".boxes-page", managed ? "Managed Home cannot manage" : "Host management is off");
    if (managed) await t.until("calls.some(c => c.command === 'byo_clouds')");
    assert.equal(await t.evaluate("calls.some(c => ['box_overview', 'box_placement', 'discover_box_hosts'].includes(c.command))"), false);
    assert.equal(await t.evaluate("calls.some(c => c.command === 'byo_clouds')"), managed);
  }, { query: "theme=dark" });
}

check("while agentd does not answer, Boxes still shows BYO Cloud and Account still leads to the sign-in", async (t) => {
  await launch(t, false, { down: "agentd does not answer." });
  await openSettings(t, "boxes");
  await t.see(".boxes-page > .boxes-trouble", "agentd does not answer.");
  await t.see('.boxes-page [aria-label="BYO Cloud"]', "Run Skydocked on a server in your own cloud account.");
  assert.equal(await t.evaluate("document.querySelector('.boxes-page [aria-label=\"BYO Cloud\"] h3').innerText"), "BYO Cloud");
  await t.click('[data-page="account"]');
  await t.see(".settings-page", "agentd does not answer.");
  assert.ok(await t.evaluate("parseFloat(getComputedStyle(document.querySelector('.home-link')).marginTop)") > 16);
  await t.click('[data-action="open-home"]');
  await t.see(".home-settings", "Sign in");
}, { query: "theme=dark" });

check("with Skydocked Home, the sidebar and the share dialog show the Home account", async (t) => {
  await launch(t, true);
  await t.see(".sidebar-account-name", "owner@skydocked.test");
  await t.click('[data-action="share"]');
  await t.see(".people", "owner@skydocked.test");
}, { query: "theme=dark" });

check("without a managed address, an operator enters the service address", async (t) => {
  await launch(t, false);
  await openHomeSignIn(t);
  await t.see(".home-settings", "Skydocked Cloud service address");
  assert.equal(await t.evaluate("document.querySelector('[name=server]').placeholder"), "https://");
  assert.doesNotMatch(await t.evaluate("document.querySelector('.home-settings').innerText"), /\.com|\.org|\.net/);
}, { query: "theme=dark" });

check("Account keeps the Skydocked Cloud plan, reserves the Home box and leads to the sign-in", async (t) => {
  const account = {
    email: "owner@skydocked.test", plan: "starter", standing: "good", quota: 2, endsAt: null,
    plans: [{ id: "starter", name: "Starter", boxes: 1 }, { id: "pro", name: "Pro", boxes: 3 }],
    boxes: [
      { id: "home", name: "Home box", status: "running", createdAt: "2026-12-01T00:00:00Z", isHome: true },
      { id: "work", name: "Work box", status: "running", createdAt: "2026-12-02T00:00:00Z" },
    ],
  };
  await launch(t, false, { cloud: { state: "signed_in", account } });
  await openSettings(t, "account");
  await t.see(".cloud", "Manage billing");
  await t.see(".cloud", "Skydocked Home runs on this box");
  assert.doesNotMatch(await t.evaluate("document.querySelector('.settings-page').innerText"), /Sam Okafor|fictional/);
  assert.deepEqual(await t.evaluate("[...document.querySelectorAll('[data-open-box]')].map((el) => el.dataset.openBox)"), ["work"]);
  await t.click('[aria-label="More for Home box"]');
  assert.deepEqual(await t.evaluate("[...document.querySelectorAll('.menu [role^=menuitem]')].map((el) => el.innerText.trim())"), ["Restart"]);
  await t.key("Escape");
  await t.click('[data-action="open-home"]');
  await t.see(".home-settings", "Sign in");
  assert.equal(await t.evaluate("document.querySelectorAll('.dialog-settings').length"), 1);
  await t.click(".settings-back");
  await t.see(".cloud", "Manage billing");
  assert.equal(await t.evaluate("document.activeElement.dataset.action"), "open-home");
  await t.click('[data-action="open-home"]');
  await t.see(".home-settings", "Sign in");
  await t.click('[data-page="account"]');
  await t.see(".cloud", "Manage billing");
}, { query: "theme=dark" });

check("signed in to Skydocked Home, Account has its status and sign-out, and no billing or box controls", async (t) => {
  await launch(t, true);
  await openSettings(t, "account");
  await t.see(".home-settings", "owner@skydocked.test");
  await t.see(".home-settings", "Skydocked Cloud, skydocked.test");
  await t.see(".home-settings", "Bots saved to Skydocked Home");
  await t.see(".home-settings", "No message drafts");
  await t.see(".home-settings", "Sign out");
  await t.see(".home-settings", "Plan and billing cannot be changed while you are signed in to Skydocked Home.");
  assert.equal(await t.evaluate("document.querySelectorAll('.cloud, [data-action^=cloud-], [data-open-box]').length"), 0);
  assert.doesNotMatch(await t.evaluate("document.querySelector('.settings-page').innerText"), /Start over/);
  assert.equal(await t.evaluate("calls.some((c) => ['cloud_view', 'act_on_cloud'].includes(c.command))"), false);
}, { query: "theme=dark" });

const cli = { provider: "claude-cli", name: "Skydocked Test CLI", path: null, version: null, problem: null, signedIn: null, worksSignedOut: false, models: [], login: null, methods: ["browser"], install: { command: "npm install test-cli", run: null } };
for (const connected of [false, true]) {
  check(connected ? "providers in Skydocked Home explain where keys live and offer no CLI" : "providers on a local Skydocked offer the CLI and no Home note", async (t) => {
    await launch(t, connected, { overview: { configured: { provider: "fake" }, api: [], cli: [cli] } });
    await openSettings(t, "providers");
    await t.see(".providers", "Update agentd to manage multiple accounts");
    const text = await t.evaluate("document.querySelector('.providers').innerText");
    if (connected) {
      assert.match(text, /API keys you enter here are stored on your Skydocked Cloud box\. Keys on a local Skydocked stay on that computer and never transfer when you move\./);
      assert.match(text, /does not support CLI sign-in or install/);
      assert.doesNotMatch(text, /Skydocked Test CLI|Install|Runs on your computer/);
    } else {
      assert.match(text, /Skydocked Test CLI/);
      assert.doesNotMatch(text, /Skydocked Cloud box|never transfer/);
    }
  }, { query: "theme=dark" });
}

for (const privateHomeCli of [false, true, undefined]) {
  check(`Home provider search and account access with privateHomeCli=${privateHomeCli}`, async (t) => {
    const api = ["openai", "gemini", "openrouter"].map((provider) => ({
      provider, key: { name: "API_KEY", configured: false, source: null, shadowedBy: null },
      models: [], problem: null, modelsProblem: null,
    }));
    await launch(t, true, { overview: { configured: { provider: "fake" }, api, cli: [], accounts: [], privateHomeCli } });
    await openSettings(t, "providers");
    await t.see(".providers", "Gemini");
    await t.see(".providers", "OpenRouter");
    await t.click('[aria-label="Search providers"]');
    await t.type("codex");
    await t.see(".providers", "OpenAI");
    await t.click('.provider[data-provider="openai"] button');
    await t.see(".providers", "Subscription sign-in is unavailable");
    if (privateHomeCli === false) {
      await t.see(".providers", "read-only");
      assert.doesNotMatch(await t.evaluate("document.querySelector('.providers').innerText"), /Add API key/);
    } else {
      await t.see(".providers", "Add API key");
    }
  }, { query: "theme=dark" });
}

check("onboarding leads to the Skydocked Home sign-in", async (t) => {
  await launch(t, false, { cloudUrl: "https://cloud.skydocked.test" });
  await t.see(".onboarding", "Already have a Skydocked Cloud plan?");
  await t.click('.onboarding [data-action="open-home"]');
  await t.see(".home-settings", "cloud.skydocked.test");
}, { query: "theme=dark&onboarding" });

check("setup in Skydocked Home says where a key is stored, and offers no install", async (t) => {
  const key = { name: "OPENAI_API_KEY", configured: false, source: null, shadowedBy: null };
  await launch(t, true, { overview: {
    configured: { provider: "openai", model: "gpt-sample", effort: null }, cli: [],
    api: [{ provider: "openai", key, problem: "openai has no API key", models: [], modelsProblem: null }],
  } });
  await t.see(".onboarding-status", "Your Bots answer through it. Add an API key.");
  await t.see(".onboarding-more", "API keys you enter here are stored on your Skydocked Cloud box.");
  assert.equal(await t.evaluate(`Boolean(document.querySelector('.onboarding input[name="key"]'))`), true);
  assert.doesNotMatch(await t.evaluate(`document.querySelector(".onboarding").innerText`), /Install|files on this computer/);
}, { query: "theme=dark&onboarding" });

check("discarding a bot edit after starting offline leaves message drafts on the device", async (t) => {
  await launch(t, true, { saves: true });
  await t.click("#composer-input");
  await t.type("Keep this message");
  await t.evaluate("sessionStorage.setItem('fail', 'Skydocked Home is offline.')");
  await t.click('#sidebar [data-bot="ada"]', "right");
  await t.pick("Pin");
  await t.see(".home-notice", "Bot changes are only on this device");
  await t.open(t.url);
  await t.see(".home-empty", "Message drafts are kept on this device");
  await t.click(".home-notice button");
  await t.see(".home-settings", "1 message draft");
  await t.evaluate("sessionStorage.setItem('revision', '9'); sessionStorage.removeItem('fail')");
  await t.mark("[...document.querySelectorAll('.home-settings button')].find(el => el.innerText === 'Reload saved bots')");
  await t.click(".dialog-small[open] [type=submit]");
  await t.see(".home-settings", "Bots saved to Skydocked Home");
  assert.equal(await t.evaluate("calls.some(c => c.command === 'save_home_profile')"), false);
  await t.open(t.url);
  await t.until(`document.querySelector('#sidebar [data-bot="ada"]')?.title === "Draft on this device: Keep this message"`);
  await t.gone(".home-notice");
  assert.equal(await t.evaluate("JSON.parse(sessionStorage.getItem('doc:skydocked')).value.draftRevision ?? null"), null);
  assert.equal(await t.evaluate("sessionStorage.getItem('revision')"), "9");
}, { query: "theme=dark" });

check("bot changes and drafts stay visible while pending, offline and after a restart", async (t) => {
  await launch(t, true, { saves: true });
  await t.click("#composer-input");
  await t.type("words only this device has");
  await t.until(`document.querySelector('#sidebar [data-bot="ada"]')?.title === "Draft on this device: words only this device has"`);

  await t.evaluate("sessionStorage.setItem('fail', 'Skydocked Home is offline.')");
  await t.click('#sidebar [data-bot="ada"]', "right");
  await t.pick("Pin");
  await t.see(".home-notice", "Bot changes are only on this device");
  await t.see(".home-notice", "Try again");
  await openSettings(t, "account");
  await t.see(".home-settings", "Bot changes are only on this device");
  await t.see(".home-settings", "Skydocked Home is offline. They have not saved to Skydocked Home.");
  await t.see(".home-settings", "1 message draft");
  await t.see(".home-settings", "Kept on this device only");
  await t.click(".home-settings button");
  await t.see(".dialog-small[open]", "Bot changes that have not saved to Skydocked Home will not appear in local mode");
  await t.see(".dialog-small[open]", "come back when you sign in to it again");
  await t.click('.dialog-small[open] [data-action="close-dialog"]');

  // The app closes while Skydocked Home cannot be reached.
  const device = "sessionStorage.getItem('doc:skydocked')";
  const cached = await t.evaluate(device);
  assert.equal(JSON.parse(cached).value.draftRevision, 4);
  await t.open(t.url);
  await t.see(".home-empty", "Skydocked could not load your bots.");
  await t.see(".home-empty", "Bot changes from your last session are kept on this device");
  await t.see(".home-empty", "Message drafts are kept on this device too.");
  assert.equal(await t.evaluate("document.querySelector('#sidebar')"), null);
  assert.equal(await t.evaluate(device), cached);

  // Skydocked Home comes back. The copy on this device is shown, and Skydocked does not claim it saved.
  await t.evaluate("sessionStorage.removeItem('fail')");
  await t.click(".home-empty .is-solid");
  await t.until('document.querySelector("#sidebar [data-bot]")');
  await t.see(".home-notice", "Bot changes have not saved to Skydocked Home");
  await t.see(".home-notice", "Save now");
  assert.equal(await t.evaluate("document.querySelector('#composer-input').value"), "words only this device has");
  assert.equal(await t.evaluate("calls.some((c) => c.command === 'save_home_profile')"), false);
  const beforeRefusal = await t.evaluate(`(sessionStorage.setItem('disk-offline', '1'), ${device})`);
  await t.click("#composer-input");
  await t.key("End");
  await t.type(" edited");
  await t.see(".toast", "Changes are not being saved in this window");
  assert.equal(await t.evaluate(device), beforeRefusal);

  await t.evaluate("sessionStorage.removeItem('disk-offline')");
  await t.mark("[...document.querySelectorAll('.home-notice button')].find((el) => el.innerText === 'Save now')");
  await t.gone(".home-notice");
  const writes = await t.evaluate("calls.filter((c) => c.command === 'save_home_profile').map((c) => c.args)");
  assert.deepEqual(writes.map(({ revision }) => revision), [4]);
  assert.equal(writes[0].bots[0].profile.pinned, true);
  assert.doesNotMatch(JSON.stringify(writes), /words only this device has/);
  await t.until(`JSON.parse(${device}).value.draftRevision === undefined`);
  assert.equal(JSON.parse(await t.evaluate(device)).value.view.drafts.ada, "words only this device has edited");
  await openSettings(t, "account");
  await t.see(".home-settings", "Bots saved to Skydocked Home");
  await t.see(".home-settings", "1 message draft");
  await t.open(t.url);
  await t.until(`document.querySelector('#sidebar [data-bot="ada"]')?.title === "Draft on this device: words only this device has edited"`);
}, { query: "theme=dark" });

await run(process.argv.slice(2));
