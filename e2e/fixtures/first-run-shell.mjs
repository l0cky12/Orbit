/**
 * Runs in the page before the app and answers it like the desktop shell of a new installation.
 * Everything here is simulated. It proves what the app does with an answer, not that a real provider gives that answer.
 * The state lives in localStorage, so a reload acts like a restart. A test changes it with `firstRun.set`.
 */
export function firstRunShell(first) {
  const KEY = "first-run-fixture";
  const base = { claude: "missing", codex: "missing", key: false, agentd: { state: "connected", url: "http://127.0.0.1" }, sandbox: "works", platform: "linux", configured: "anthropic", overview: "answers", plans: {}, localAi: "fits", localRun: null, localReady: false, login: "completes", polls: 0, models: true, reply: "Here is a first plan." };
  const state = { ...base, ...first, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  const callbacks = new Map();
  const listeners = new Map();
  let serial = 0;
  const tell = (event) => callbacks.get(listeners.get(event))?.({ event, id: 1, payload: null });
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));
  const set = (change) => {
    Object.assign(state, change);
    save();
    if ("agentd" in change || "sandbox" in change) tell("desktop-changed");
  };
  const refuse = (message) => {
    throw { kind: "unreachable", message };
  };
  const model = (id, name) => ({ id, name, efforts: ["low", "medium", "high"], defaultEffort: null });
  const tools = {
    claude: { provider: "claude-cli", name: "Claude Code", path: "/home/sample/.local/bin/claude", version: "2.1.358", methods: ["browser"], models: [model("claude-opus-5-6", "Opus 5.6"), model("claude-sonnet-5-6", "Sonnet 5.6"), model("claude-haiku-5-5", "Haiku 5.5")], command: "npm install --global --prefix ~/.local @anthropic-ai/claude-code" },
    codex: { provider: "codex-cli", name: "Codex", path: "/home/sample/.local/bin/codex", version: "0.180.0", methods: ["browser", "device"], models: [model("gpt-6.3-astra", "GPT-6.3-Astra"), model("gpt-6.2-sol", "GPT-6.2-Sol"), model("gpt-6.1-terra", "GPT-6.1-Terra"), model("gpt-6-luna", "GPT-6-Luna")], command: "npm install --global --prefix ~/.local @openai/codex" },
  };
  const TOO_OLD = "cannot be used: this is version 0.9.0, and agentd works only with the versions it was tested with (0.179.0, 0.180.0). Install one of these versions, or update Skydocked";
  const run = (status) => ({ state: status, output: "npm http fetch GET 200 https://registry.npmjs.org/ 214ms", error: status === "failed" ? "npm could not write to ~/.local." : null, startedAt: "2026-01-01T00:00:00Z" });
  const cli = (id) => {
    const { command, ...tool } = tools[id];
    const is = state[id];
    const found = !["missing", "installing", "install-failed"].includes(is);
    const usable = found && is !== "outdated";
    return {
      ...tool, path: found ? tool.path : null, version: found ? (is === "outdated" ? "0.9.0" : tool.version) : null, worksSignedOut: false,
      problem: is === "outdated" ? `${tool.name} ${TOO_OLD}` : null,
      signedIn: is === "silent" || !usable ? null : is === "signed-in",
      plan: is === "signed-in" ? state.plans[id] ?? null : null, usesApiKey: false,
      models: usable && state.models ? tool.models : [],
      login: is === "signing-in" ? login("pending") : ["failed", "cancelled", "timed_out"].includes(is) ? login(is) : null,
      install: { command, run: is === "installing" ? run("pending") : is === "install-failed" ? run("failed") : null },
    };
  };
  const login = (status) => ({ state: status, method: "browser", url: status === "pending" ? "https://example.com/sign-in" : null, code: null, acceptsCode: false, error: null, startedAt: "2026-01-01T00:00:00Z" });
  const absent = (provider, name) => ({ provider, name, path: null, version: null, problem: null, signedIn: null, worksSignedOut: false, models: [], login: null, methods: ["device"], install: { command: `npm install --global --prefix ~/.local ${name.toLowerCase()}`, run: null } });
  const idOf = (provider) => (provider === "claude-cli" ? "claude" : "codex");
  const api = (provider, name, configured) => ({ provider, problem: configured || provider === "anthropic" ? null : `${provider} has no API key: set ${name} in the daemon environment or in secrets.json`, key: { name, configured, source: configured ? "provider-keys.enc" : null, shadowedBy: null }, models: configured && state.key !== "rejected" ? [model("gpt-sample", "GPT Sample")] : [], modelsProblem: configured && state.key === "rejected" ? "OpenAI did not accept the API key." : null });
  const account = (id, label, isDefault) => ({ provider: "openai", id, label, isDefault, login: null, key: null });
  const overview = () => ({
    ...(state.namedAccount && { accounts: [account("primary", "Main", false), account("work", state.namedAccount, true)] }),
    configured: { provider: state.configured, model: state.configured === "openai" ? "gpt-sample" : "claude-opus-5-6", effort: null, isStock: state.configured === "anthropic" },
    cli: [cli("claude"), cli("codex"), absent("grok-cli", "Grok"), absent("opencode-cli", "OpenCode")],
    api: [api("openai", "OPENAI_API_KEY", Boolean(state.key)), api("anthropic", "ANTHROPIC_API_KEY", false), { provider: "ollama", key: null, problem: null, models: state.localReady ? [{ id: "gemma4:12b", name: "gemma4:12b", efforts: [], defaultEffort: null }] : [], modelsProblem: null }, api("gemini", "GEMINI_API_KEY", false)],
  });
  const localRun = (change) => ({ state: "pending", step: "install", model: null, received: 0, total: null, signInUrl: null, error: null, result: null, waitSeconds: null, ...change });
  const LOCAL_STEPS = [
    { step: "install", received: 9e8, total: 1.8e9 }, { step: "start" }, { step: "download", model: "gemma4:12b", received: 4e9, total: 8e9 }, { step: "try", model: "gemma4:12b" },
  ];
  const localView = () => ({
    memory: 32e9, gpu: state.localAi === "slow" ? null : { name: "GeForce RTX 4070", memory: 12e9 }, server: state.localReady ? "running" : "missing", plan: null,
    model: state.localAi === "slow" ? "qwen3.5:4b" : "gemma4:12b", ready: state.localReady ? "gemma4:12b" : null, isSlow: state.localAi === "slow", download: 9.8e9, hasRoom: state.localAi !== "full", run: state.localRun,
  });
  const SANDBOX_LOG = { missing: "spawn bwrap ENOENT", blocked: "bwrap: setting up uid map: Permission denied", other: "the test command ended with {\"kind\":\"timed_out\"}" };
  const report = () => ({
    collectedAt: "2026-01-01T00:00:00Z", skydockedVersion: "0.2.0", nodeVersion: "v24.0.0",
    os: { platform: state.platform, name: state.platform === "win32" ? "Windows 11" : "Ubuntu 26.04 LTS", kernel: "7.0.0", arch: "x64" },
    bwrap: { available: state.sandbox !== "missing", version: state.sandbox === "missing" ? null : "0.11.0" },
    daemon: { state: "running", home: "/home/sample/.agentd", url: "http://127.0.0.1", workspace: "/home/sample/workspace", config: "readable", provider: "anthropic" },
    log: { entries: [
      { time: "2026-01-01T00:00:00Z", level: "info", message: "daemon started" },
      ...(SANDBOX_LOG[state.sandbox] ? [{ time: "2026-01-01T00:00:01Z", level: "error", message: `run_command is off, because ${state.platform === "win32" ? "the Windows sandbox" : "bubblewrap (bwrap)"} cannot start`, reason: SANDBOX_LOG[state.sandbox] }] : []),
    ] },
  });
  const rule = (name) => ({ name, description: name, available: true, default: "ask", reason: "", rule: null, allowRefused: null });
  let emit;
  let seq = 0;
  let index = 1;
  const answers = {
    home_status: () => ({ kind: "local" }),
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    load_documents: () => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith("shell:")).map(([key, text]) => [key.slice(6), text])),
    // `losesDocument` stands for a crash before that document reached the disk.
    save_document: ({ key, text }) => {
      if (key === state.refusesDocument) throw { kind: "io", message: "The disk is full." };
      if (key !== state.losesDocument) localStorage.setItem(`shell:${key}`, text);
    },
    desktop_status: () => ({ agentd: state.agentd, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null, openAtLogin: false }),
    provider_overview: async () => {
      while (state.agentd.state === "connecting") await new Promise((resolve) => setTimeout(resolve, 20));
      if (state.agentd.state !== "connected") refuse(state.agentd.reason);
      if (state.overview === "fails") refuse("agentd took too long to answer");
      if (state.overview === "hangs") await new Promise(() => {});
      if (state.overviewMs) await new Promise((resolve) => setTimeout(resolve, state.overviewMs));
      return overview();
    },
    start_login: ({ provider }) => {
      set({ [idOf(provider)]: "signing-in", polls: 0 });
      return login("pending");
    },
    login_status: ({ provider }) => {
      const id = idOf(provider);
      if (state[id] !== "signing-in") return cli(id).login ?? login("completed");
      set({ polls: state.polls + 1 });
      if (state.login === "waits" || state.polls < 2) return login("pending");
      set({ [id]: state.login === "completes" ? "signed-in" : state.login });
      return login(state.login === "completes" ? "completed" : state.login);
    },
    cancel_login: ({ provider }) => {
      set({ [idOf(provider)]: "cancelled" });
      return login("cancelled");
    },
    start_install: ({ provider }) => {
      set({ [idOf(provider)]: "installing", polls: 0 });
      return run("pending");
    },
    install_status: ({ provider }) => {
      const id = idOf(provider);
      set({ polls: state.polls + 1 });
      if (state.polls < 2) return run("pending");
      set({ [id]: state.install === "fails" ? "install-failed" : "signed-out" });
      return run(state.install === "fails" ? "failed" : "completed");
    },
    local_ai: () => {
      if (state.localRun?.state === "pending") {
        const step = LOCAL_STEPS[state.polls];
        if (step) set({ polls: state.polls + 1, localRun: localRun(step) });
        else if (state.localAi === "slow") set({ localRun: localRun({ state: "too_slow", step: "try", waitSeconds: 700 }) });
        else set({ localReady: true, localRun: localRun({ state: "completed", step: "try", result: "gemma4:12b" }) });
      }
      return localView();
    },
    set_up_local_ai: () => {
      set({ polls: 0, localRun: localRun({}) });
      return state.localRun;
    },
    cancel_local_ai: () => {
      set({ localRun: localRun({ state: "cancelled" }) });
      return state.localRun;
    },
    save_provider_key: ({ provider }) => {
      set({ key: state.rejectsKey ? "rejected" : true });
      return api(provider, "OPENAI_API_KEY", true);
    },
    delete_provider_key: ({ provider }) => {
      set({ key: false });
      return api(provider, "OPENAI_API_KEY", false);
    },
    list_tool_rules: () => {
      if (state.agentd.state !== "connected" || state.sandbox === "unknown") refuse("agentd took too long to answer");
      return [rule("read_file"), rule("write_file"), ...(state.sandbox === "works" ? [rule("run_command")] : [])];
    },
    collect_diagnostics: () => JSON.stringify(report()),
    list_memories: () => JSON.parse(localStorage.getItem("fixture:memories") ?? "[]"),
    delete_memory: ({ memoryId }) => localStorage.setItem("fixture:memories", JSON.stringify(answers.list_memories().filter(({ id }) => id !== memoryId))),
    open_session: async ({ botName }) => {
      while (state.holdsName) await new Promise((resolve) => setTimeout(resolve, 20));
      if (state.agentd.state !== "connected") refuse("agentd is not running");
      if (state.refusesName) throw { kind: "invalid", message: "agentd does not accept this name." };
      globalThis.firstRun.opened.push(botName);
    },
    add_memory: ({ memory }) => {
      if (state.agentd.state !== "connected") refuse("agentd is not running");
      const known = answers.list_memories();
      const now = new Date().toISOString();
      const added = { scope: null, ...memory, id: known.length + 1, createdAt: now, updatedAt: now };
      localStorage.setItem("fixture:memories", JSON.stringify([...known, added]));
      return added;
    },
    follow: ({ botId, updates }) => {
      callbacks.get(updates.id)?.({ index: 0, message: { kind: "opening", lastSeq: 0 } });
      if (botId === "chief-of-staff") {
        index = 1;
        emit = (events) => callbacks.get(updates.id)?.({ index: index++, message: { kind: "events", events: events.map((event) => ({ ...event, seq: ++seq, at: new Date().toISOString() })) } });
      }
      return "subscription";
    },
    send_message: (message) => {
      globalThis.firstRun.sent.push(message);
      const { text, turnId } = message;
      emit?.([{ kind: "turn_started", turnId, text }]);
      setTimeout(() => emit?.([
        { kind: "assistant_message", turnId, content: [{ type: "text", text: state.reply }] },
        { kind: "turn_ended", turnId, status: "completed", reason: "" },
      ]), 50);
    },
    list_dictionary: () => [],
    list_pulled_skills: () => ({ skills: [], broken: [] }),
    act_on_skill_packs: () => ({ catalogs: [], downloads: [], problems: [] }),
    "plugin:event|listen": ({ event, handler }) => void listeners.set(event, handler),
  };
  globalThis.firstRun = { set, state, sent: [], said: [], opened: [] };
  document.ariaNotify = (text) => void globalThis.firstRun.said.push(text);
  globalThis.isTauri = true;
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: (callback) => (callbacks.set(++serial, callback), serial),
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (command, args) => answers[command]?.(args) ?? null,
  };
}
