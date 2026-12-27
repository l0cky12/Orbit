import assert from "node:assert/strict";
import { suite } from "./checks.mjs";

const { check, run } = suite(new URL("../../app/dist/index.html", import.meta.url).href);

function desktop(connected) {
  const callbacks = [];
  const calls = [];
  const user = { id: "owner", email: "owner@orbit.test" };
  const answers = {
    home_status: () => connected ? { kind: "home", server: "https://orbit.test", account: user } : { kind: "local" },
    home_profile: () => ({
      revision: 4, byBot: { ada: "chat" }, botByRoutine: {},
      bots: [{ id: "ada", name: "Ada", profile: null, selection: null, instructions: "" }],
    }),
    home_revision: () => 4,
    save_home_profile: () => { throw "Bots changed on another device."; },
    load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
    desktop_status: () => ({ agentd: { state: "connected", url: "https://orbit.test" }, shortcut: { state: "off" } }),
    follow: ({ updates }) => callbacks[updates.id]({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
    provider_overview: () => ({ configured: { provider: "fake" }, cli: [] }),
    list_dictionary: () => [],
  };
  Object.assign(globalThis, {
    isTauri: true, calls,
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (callback) => callbacks.push(callback) - 1,
      unregisterCallback() {},
      invoke: async (command, args) => {
        calls.push({ command, args });
        return answers[command]?.(args) ?? null;
      },
    },
  });
}

async function launch(t, connected) {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: `(${desktop})(${connected})` });
  await t.open(t.url);
  await t.until('document.querySelector("#sidebar [data-bot]")');
}

for (const move of [false, true]) {
  check(move ? "move sends bots after consent" : "joining a home keeps local bots private", async (t) => {
    await launch(t, false);
    await t.key(",", { ctrl: true });
    await t.click('[data-page="home"]');
    await t.see(".home-settings", "Sign in and restart");
    assert.equal(await t.evaluate("document.querySelector('[name=move]').checked"), false);
    if (move) {
      await t.click("[name=move]");
      await t.see(".home-settings", "provider secrets stay here");
    }
    assert.ok(await t.evaluate("document.querySelector('.settings-page').scrollWidth <= document.querySelector('.settings-page').clientWidth"));
    for (const [name, value] of [["server", "https://orbit.test"], ["email", "owner@orbit.test"], ["password", "test-password"]]) {
      await t.click(`[name=${name}]`);
      await t.type(value);
    }
    await t.click('.home-settings [type="submit"]');
    await t.until("calls.some(c => c.command === 'home_restart')");
    const calls = await t.evaluate("calls.filter(c => ['save_document','home_login','home_restart'].includes(c.command))");
    assert.deepEqual(calls.slice(-3).map(({ command }) => command), ["save_document", "home_login", "home_restart"]);
    const { bots, ...login } = calls.at(-2).args;
    assert.deepEqual(login, { server: "https://orbit.test", email: "owner@orbit.test", password: "test-password", move });
    assert.deepEqual(bots.map(({ id }) => id), move ? ["chief-of-staff"] : []);
    assert.doesNotMatch(JSON.stringify(calls.filter((c) => c.command === "save_document")), /test-password/);
    assert.equal(await t.evaluate("document.querySelector('[name=password]').value"), "");
  }, { query: "theme=dark", width: move ? 420 : 1100, height: 820 });
}

check("a rejected edit offers the saved home and supports signing out", async (t) => {
  await launch(t, true);
  await t.click('#sidebar [data-bot="ada"]', "right");
  await t.pick("Pin");
  await t.see(".home-notice", "Bots changed on another device");
  await t.click(".home-notice button");
  await t.see(".home-settings", "owner@orbit.test");
  await t.mark("[...document.querySelectorAll('.home-settings button')].find(el => el.innerText === 'Reload saved bots')");
  await t.click(".dialog-small[open] [type=submit]");
  await t.see(".home-settings", "Bots saved to Orbit Home");
  await t.gone(".home-notice");
  await t.click(".home-settings button");
  await t.click(".dialog-small[open] [type=submit]");
  await t.until("calls.some(c => c.command === 'home_restart')");
  assert.deepEqual(await t.evaluate("calls.filter(c => ['home_logout','home_restart'].includes(c.command)).map(c => c.command)"), ["home_logout", "home_restart"]);
}, { query: "theme=dark" });

await run(process.argv.slice(2));
