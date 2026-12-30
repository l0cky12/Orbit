import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createFirstRun } = await load("/src/components/onboarding/first-run.ts");
const { firstModelOf, lacksProvider, mayHaveSubscription, readinessOf, startingModel } = await load("/src/core/providers/readiness.ts");
const { sampleOverview, signedOutOverview } = await load("/src/core/providers/sample.ts");

const memory = () => {
  const texts = new Map();
  return { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
};
const launch = (storage, hasSavedData = false) => createFirstRun({ storage: () => storage, hasSavedData });

const [claude, codex] = sampleOverview.cli;
const key = { name: "OPENAI_API_KEY", configured: true, source: "secrets.json", shadowedBy: null };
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
  assert.equal(startingModel(withKey({ ...stray, source: "secrets.json" }, signedIn))?.provider, "anthropic");
  assert.equal(mayHaveSubscription(withKey(stray, [])), true);
  assert.equal(mayHaveSubscription(withKey({ ...stray, source: "secrets.json" }, [])), false);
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
