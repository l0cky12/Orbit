// Runs in the page before Skydocked starts, so it can use nothing from this file.
// Documents live in sessionStorage, so loading the page again plays a restart of the app.
export function desktop(options) {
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
    box_network: () => options.network ?? null,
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
    home_sync_status: () => sessionStorage.getItem("enrolled")
      ? { key: "owner", session: "test", email: user.email, server: "https://skydocked.test" } : null,
    home_sync: ({ snapshot }) => {
      if (failure()) throw "offline";
      if (snapshot) sessionStorage.setItem("sync", JSON.stringify({ ...snapshot, revision: snapshot.revision + 1 }));
      return JSON.parse(stored("sync", '{"revision":0,"appearance":null}'));
    },
    home_disconnect: () => sessionStorage.removeItem("enrolled"),
    home_login: ({ move, remote }) => {
      if (options.loginError) throw options.loginError;
      if (!move && !remote) sessionStorage.setItem("enrolled", "yes");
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
    follow: ({ updates }) => {
      const events = options.events ?? [];
      callbacks[updates.id]({ index: 0, message: { kind: "opening", lastSeq: events.length } });
      if (events.length) callbacks[updates.id]({ index: 1, message: { kind: "events", events } });
    },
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
