import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");

const { createFirstRun } = await load("/src/components/onboarding/first-run.ts");
const { firstModelOf, lacksProvider, mayHaveSubscription, readinessOf, startingModel } = await load("/src/core/providers/readiness.ts");
const { checkCommands, setupOf } = await load("/src/components/onboarding/setup.ts");
const { sampleOverview, signedOutOverview } = await load("/src/core/providers/sample.ts");

const memory = () => {
  const texts = new Map();
  return { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
};
const launch = (storage, hasSavedData = false) => createFirstRun({ storage: () => storage, hasSavedData });

const [claude, codex] = sampleOverview.cli;
const key = { name: "OPENAI_API_KEY", configured: true, source: "provider-keys.enc", shadowedBy: null };
const overviewOf = (change) => ({ ...sampleOverview, configured: { provider: "openai", model: "gpt-sample", effort: null }, ...change });
const apiOf = (provider, change = {}) => ({ provider, key, problem: null, models: [], modelsProblem: null, ...change });
const withApi = (entry) => overviewOf({ api: [apiOf("openai", entry)] });
const listed = [{ id: "some-model", name: "Some model", efforts: [], defaultEffort: null }];
const noKey = { key: { ...key, configured: false }, problem: "openai has no API key" };

test("the built-in fake provider can answer without a key or model list only when configured", () => {
  const configured = { provider: "fake", model: null, effort: null };
  const overview = overviewOf({ configured, cli: [], api: [] });
  assert.equal(lacksProvider(overview), false);
  assert.equal(startingModel(overview)?.provider, "fake");
  assert.equal(lacksProvider(overviewOf({ cli: [], api: [] }), configured), true);
});

test("the wizard shows on the first launch and not after it was completed", () => {
  const storage = memory();
  const first = launch(storage);
  assert.equal(first.begin(), true);
  first.complete();
  assert.equal(launch(storage, true).begin(), false);
  assert.deepEqual(JSON.parse(storage.getItem("onboarding_completed")), { version: 1, value: true });
});

test("a wizard that was left halfway shows again, even after Skydocked saved other data", () => {
  const storage = memory();
  launch(storage).begin();
  assert.equal(launch(storage, true).begin(), true);
});

test("a Skydocked that was used before the wizard existed does not show it", () => {
  const storage = memory();
  assert.equal(launch(storage, true).begin(), false);
  assert.equal(storage.getItem("onboarding_completed"), null);
});

test("storage that refuses to work does not stop the wizard", () => {
  const blocked = createFirstRun({ storage: () => { throw new Error("blocked"); }, hasSavedData: false });
  assert.equal(blocked.begin(), true);
  blocked.complete();
});

test("a CLI is ready only when it is installed and signed in", () => {
  const stateOf = (change) => readinessOf("claude-cli", overviewOf({ cli: [{ ...claude, ...change }] })).state;
  assert.equal(stateOf({}), "ready");
  assert.equal(stateOf({ signedIn: false }), "missing");
  assert.equal(stateOf({ signedIn: null }), "unknown");
  assert.equal(stateOf({ path: null, signedIn: null }), "missing");
});

test("a CLI that agentd cannot use is not ready, says why, and does not hide the missing provider", () => {
  const problem = "Codex cannot be used: this is version 0.9.0";
  const outdated = { ...codex, path: "/usr/bin/codex", signedIn: null, problem };
  const overview = overviewOf({ cli: [outdated], api: undefined, configured: { provider: "codex-cli", model: "gpt", effort: null } });
  assert.deepEqual(readinessOf("codex-cli", overview), { state: "missing", reason: problem });
  assert.equal(lacksProvider(overview), true);
});

test("a CLI with models that need no account is ready while it is signed out", () => {
  const opencode = { ...sampleOverview.cli.find(({ provider }) => provider === "opencode-cli"), path: "/usr/bin/opencode", signedIn: false };
  const stateOf = (change) => readinessOf("opencode-cli", overviewOf({ cli: [{ ...opencode, ...change }] })).state;
  assert.equal(stateOf({ models: claude.models }), "ready");
  assert.equal(stateOf({ models: [] }), "missing");
});

test("an API provider is ready only when agentd reports a key and no problem", () => {
  assert.deepEqual(readinessOf("openai", withApi({})), { state: "ready" });
  assert.deepEqual(readinessOf("openai", withApi({ problem: "openai has no API key" })), { state: "missing", reason: "openai has no API key" });
  assert.equal(readinessOf("openai", withApi({ key: { ...key, configured: false } })).state, "unknown");
  assert.equal(readinessOf("openai", withApi({ key: null })).state, "ready");
  assert.equal(readinessOf("openai", overviewOf({})).state, "unknown");
});

test("a signed-in CLI starts with the configured model, or else with its first one", () => {
  assert.equal(firstModelOf(claude, sampleOverview).name, "Opus 5.6");
  assert.equal(firstModelOf(claude, overviewOf({ configured: { provider: "claude-cli", model: "claude-sonnet-5-6", effort: null } })).name, "Sonnet 5.6");
  assert.equal(firstModelOf(codex, sampleOverview), undefined);
  const silent = { ...claude, models: [] };
  assert.equal(firstModelOf(silent, overviewOf({ cli: [silent] })), undefined);
});

test("no provider is set up until a CLI is signed in or an API provider has its key", () => {
  const signedOut = sampleOverview.cli.map((cli) => ({ ...cli, signedIn: false }));
  const none = { cli: signedOut, api: undefined };
  assert.equal(lacksProvider(overviewOf(none)), true);
  assert.equal(lacksProvider(overviewOf({ ...none, cli: signedOut.map((cli) => ({ ...cli, path: null, signedIn: null })) })), true);
  assert.equal(lacksProvider({ ...withApi({ problem: "openai has no API key" }), cli: signedOut }), true);
  assert.equal(lacksProvider({ ...withApi({}), cli: signedOut }), false);
  assert.equal(lacksProvider(overviewOf({ ...none, cli: [{ ...claude, signedIn: true }] })), false);
});

test("a signed-in CLI without a model leaves the notice, unless agentd is set to use it", () => {
  const empty = { cli: [{ ...claude, signedIn: true, models: [] }], api: undefined };
  assert.equal(lacksProvider(overviewOf(empty)), true);
  assert.equal(startingModel(overviewOf(empty)), undefined);
  assert.equal(lacksProvider(overviewOf({ ...empty, configured: { provider: "claude-cli", model: "opus", effort: null } })), false);
});

test("a key for a provider that agentd is not set to use counts once that provider lists a model", () => {
  const withGemini = (change) => overviewOf({ cli: [], api: [apiOf("openai", noKey), apiOf("gemini", change)] });
  assert.equal(lacksProvider(withGemini({ models: listed })), false);
  assert.equal(lacksProvider(withGemini({ modelsProblem: "Gemini did not accept the API key." })), true);
  assert.equal(lacksProvider(withGemini({ models: listed, key: noKey.key })), true);
});

test("a server that needs no key counts when it lists a model or gets the next message", () => {
  const stock = overviewOf({ cli: [], api: [apiOf("ollama", { key: null })] });
  assert.equal(lacksProvider(stock), true);
  assert.equal(lacksProvider({ ...stock, api: [apiOf("ollama", { key: null, models: listed })] }), false);
  assert.equal(lacksProvider({ ...stock, configured: { provider: "ollama", model: "llama", effort: null } }), false);
  assert.equal(lacksProvider(stock, { provider: "ollama", model: "llama" }), false);
});

test("a CLI that does not say whether it is signed in counts only when chat uses it", () => {
  const silent = { cli: [{ ...claude, signedIn: null }], api: undefined };
  const configured = overviewOf({ ...silent, configured: { provider: "claude-cli", model: "opus", effort: null } });
  assert.equal(lacksProvider(configured), false);
  assert.equal(lacksProvider(overviewOf(silent)), true);
  assert.equal(lacksProvider(overviewOf(silent), { provider: "claude-cli", model: "opus" }), false);
});

test("a new Skydocked starts with the configured model when it can answer, or else with a signed-in CLI, or else with an API", () => {
  const signedIn = { ...claude, signedIn: true };
  const startsWith = (overview) => startingModel(overview)?.provider;
  assert.equal(startsWith({ ...withApi({}), cli: [signedIn] }), "openai");
  assert.equal(startsWith({ ...withApi({ problem: "openai has no API key" }), cli: [signedIn] }), "claude-cli");
  assert.equal(startsWith({ ...withApi({ problem: "openai has no API key" }), cli: [{ ...claude, signedIn: false }] }), undefined);
  const withGemini = overviewOf({ api: [apiOf("openai", noKey), apiOf("gemini", { models: listed })] });
  assert.equal(startsWith({ ...withGemini, cli: [signedIn] }), "claude-cli");
  assert.equal(startsWith({ ...withGemini, cli: [] }), "gemini");
});

test("a signed-in subscription comes before an API key that was only in the environment", () => {
  const stray = { name: "ANTHROPIC_API_KEY", configured: true, source: "environment", shadowedBy: null };
  const configured = { provider: "anthropic", model: "claude-opus-5-6", effort: "medium" };
  const withKey = (key, cli) => overviewOf({ configured, cli, api: [apiOf("anthropic", { key })] });
  const signedIn = [{ ...claude, signedIn: true }];
  assert.equal(startingModel(withKey(stray, signedIn))?.provider, "claude-cli");
  assert.equal(startingModel(withKey(stray, [{ ...claude, signedIn: false }]))?.provider, "anthropic");
  assert.equal(startingModel(withKey({ ...stray, source: "provider-keys.enc" }, signedIn))?.provider, "anthropic");
  assert.equal(mayHaveSubscription(withKey(stray, [])), true);
  assert.equal(mayHaveSubscription(withKey({ ...stray, source: "provider-keys.enc" }, [])), false);
});

test("a new Skydocked starts with a model that is turned off only when no other one answers", () => {
  const overview = overviewOf({ cli: [{ ...claude, signedIn: true }], api: [apiOf("openai", noKey)] });
  const [first, second] = claude.models;
  assert.equal(startingModel(overview, [`claude-cli:${first.id}`]).name, second.name);
  assert.equal(startingModel(overview, claude.models.map(({ id }) => `claude-cli:${id}`)).name, first.name);
});

test("the browser preview outside the demo has no provider", () => {
  assert.equal(lacksProvider(signedOutOverview), true);
  assert.equal(startingModel(signedOutOverview), undefined);
});

test("a new Skydocked does not pass over a configured CLI that is silent about its sign-in", () => {
  const cli = [{ ...claude, signedIn: null }, { ...codex, path: "/usr/bin/codex", signedIn: true, models: claude.models }];
  const overview = overviewOf({ cli, api: undefined, configured: { provider: "claude-cli", model: "opus", effort: null } });
  assert.equal(startingModel(overview), undefined);
});

test("a ready configured provider also respects disabled models before falling back", () => {
  const keys = claude.models.map(({ id }) => `${claude.provider}:${id}`);
  for (const [i, model] of claude.models.entries()) {
    const overview = overviewOf({
      configured: { provider: claude.provider, model: model.id, effort: null },
      cli: [claude], api: [apiOf("gemini", { models: listed })],
    });
    for (let n = 0; n <= keys.length; n++) {
      const disabled = keys.slice(0, n);
      assert.equal(startingModel(overview, disabled).key, keys[Math.max(i, n)] ?? "gemini:some-model");
    }
    assert.equal(startingModel(overview, [...keys, "gemini:some-model"]).key, keys[i]);
  }
});

const connected = { state: "connected", url: "http://127.0.0.1" };
const silentClaude = { ...claude, signedIn: null };
const setup = (change) => setupOf({ agentd: connected, overview: null, trouble: null, isStale: false, choice: undefined, ...change });
const signedInOverview = overviewOf({ cli: [{ ...claude, signedIn: true }], api: [apiOf("openai", noKey)] });
const opus = { provider: "claude-cli", model: "claude-opus-5-6", name: "Opus 5.6" };

test("setup is ready only when the provider that gets the next message is known to answer", () => {
  assert.deepEqual(setup({ overview: signedInOverview, choice: opus }), { state: "ready", provider: "claude-cli" });
  assert.equal(setup({ overview: signedInOverview }).state, "needed");
  assert.equal(setup({ overview: overviewOf({ cli: [silentClaude] }), choice: opus }).state, "unconfirmed");
});

test("setup is never ready while the answer is unknown, out of date or unreachable", () => {
  const ready = { overview: signedInOverview, choice: opus };
  assert.equal(setup({}).state, "checking");
  assert.deepEqual(setup({ trouble: "no answer" }), { state: "failed", reason: "no answer" });
  assert.deepEqual(setup({ ...ready, trouble: "no answer" }), { state: "failed", reason: "no answer" });
  assert.equal(setup({ ...ready, isStale: true }).state, "checking");
  assert.equal(setup({ ...ready, agentd: { state: "connecting" } }).state, "starting");
  assert.deepEqual(setup({ ...ready, agentd: { state: "unavailable", reason: "agentd stopped" } }), { state: "stopped", reason: "agentd stopped" });
});

test("a saved key that the provider did not accept is not ready", () => {
  const modelsProblem = "OpenAI did not accept the API key.";
  assert.equal(setup({ overview: withApi({ models: listed }) }).state, "ready");
  assert.deepEqual(setup({ overview: withApi({ modelsProblem }) }), { state: "unconfirmed", reason: modelsProblem });
});

test("an account that agentd did not check is not confirmed", () => {
  const accounts = [
    { provider: "claude-cli", id: "primary", label: "Main", isDefault: true, login: null, key: null },
    { provider: "claude-cli", id: "work", label: "Work", isDefault: false, login: null, key: null },
  ];
  const overview = { ...signedInOverview, accounts };
  assert.equal(setup({ overview, choice: { ...opus, account: "work" } }).state, "unconfirmed");
  assert.equal(setup({ overview, choice: { ...opus, account: "primary" } }).state, "ready");
  assert.equal(setup({ overview, choice: { ...opus, account: "" } }).state, "ready");
});

test("an account that was removed is not ready, even when the default account of its provider is", () => {
  const accounts = [{ provider: "claude-cli", id: "primary", label: "Main", isDefault: true, login: null, key: null }];
  assert.deepEqual(setup({ overview: { ...signedInOverview, accounts }, choice: { ...opus, account: "work" } }), { state: "removed" });
});

test("a configured provider that did not list its models keeps the next message, and setup does not call it ready", () => {
  const silent = { ...withApi({ modelsProblem: "openai did not answer in time" }), cli: [{ ...claude, signedIn: true }] };
  assert.equal(startingModel(silent)?.provider, "openai", "messages must not move to another provider without the user");
  assert.equal(lacksProvider(silent), false, "a listing that failed once must not stop a message");
  assert.deepEqual(setup({ overview: silent }), { state: "unconfirmed", reason: "openai did not answer in time" });
});

test("a chosen account is not confirmed when agentd does not report accounts", () => {
  assert.equal(setup({ overview: { ...signedInOverview, accounts: undefined }, choice: { ...opus, account: "work" } }).state, "unconfirmed");
});

test("the missing key of a provider that nobody chose asks for an account, and one that somebody chose is not confirmed", () => {
  const anthropic = apiOf("anthropic", { key: { name: "ANTHROPIC_API_KEY", configured: false, source: null, shadowedBy: null } });
  const configured = { provider: "anthropic", model: "claude-opus-5-6", effort: null };
  const overview = overviewOf({ cli: [{ ...claude, path: null, signedIn: null }], api: [anthropic] });
  assert.deepEqual(setup({ overview: { ...overview, configured: { ...configured, isStock: true } } }), { state: "needed", signIn: null });
  assert.equal(setup({ overview: { ...overview, configured: { ...configured, isStock: false } } }).state, "unconfirmed");
});

test("setup names the installed program that only needs a sign-in", () => {
  const signedOut = { ...claude, signedIn: false };
  const missing = { ...codex, path: null, signedIn: null };
  assert.deepEqual(setup({ overview: overviewOf({ cli: [missing, signedOut], api: [apiOf("openai", noKey)] }) }), { state: "needed", signIn: "Claude Code" });
  assert.deepEqual(setup({ overview: overviewOf({ cli: [missing], api: [apiOf("openai", noKey)] }) }), { state: "needed", signIn: null });
});

const reportOf = ({ reason, available = true, name = "Ubuntu 26.04 LTS", platform = "linux", log = [] }) => async () => JSON.stringify({
  nodeVersion: "v24.0.0", os: { platform, name, kernel: "7.0.0", arch: "x64" }, bwrap: { available, version: null },
  daemon: { state: "running", home: "/home/sample/.agentd", config: "readable" },
  log: { entries: [...log, ...(reason ? [{ level: "error", message: "run_command is off, because bubblewrap (bwrap) cannot start", reason }] : []), { level: "info", message: "daemon started" }] },
});
const tools = (...names) => async () => names.map((name) => ({ name, available: true }));
const commands = (listToolRules, collectDiagnostics = async () => { throw new Error("not asked for"); }) => checkCommands({ listToolRules, collectDiagnostics });

test("commands work only when agentd offers the tool that runs them", async () => {
  assert.deepEqual(await commands(tools("read_file", "run_command")), { state: "works" });
  assert.deepEqual(await commands(async () => { throw { message: "agentd took too long" }; }), { state: "unknown", reason: "agentd took too long" });
});

test("a missing sandbox, a refused one and any other failure are told apart", async () => {
  const off = tools("read_file");
  const system = "Ubuntu 26.04 LTS";
  assert.deepEqual(await commands(off, reportOf({ reason: "spawn bwrap ENOENT", available: false })), { state: "missing", system, reason: "spawn bwrap ENOENT" });
  for (const reason of ["bwrap: setting up uid map: Permission denied", "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted"]) {
    assert.deepEqual(await commands(off, reportOf({ reason })), { state: "refused", system, reason });
  }
  const other = "the test command ended with a timeout";
  assert.deepEqual(await commands(off, reportOf({ reason: other })), { state: "failed", system, reason: other });
  assert.deepEqual(await commands(off, reportOf({})), { state: "failed", system, reason: null });
  assert.equal((await commands(off, async () => "not a report")).state, "failed");
});

test("on Windows a sandbox that fails is never blamed on bubblewrap", async () => {
  const report = reportOf({ reason: "Access is denied. Permission denied", available: false, platform: "win32", name: "Windows 11" });
  assert.equal((await commands(tools("read_file"), report)).state, "failed");
});
