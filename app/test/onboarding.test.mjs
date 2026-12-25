import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createFirstRun } = await load("/src/components/onboarding/first-run.ts");
const { firstModelOf, lacksProvider, readinessOf, startingModel } = await load("/src/core/providers/readiness.ts");
const { sampleOverview } = await load("/src/core/providers/sample.ts");

const memory = () => {
  const texts = new Map();
  return { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
};
const launch = (storage, hasSavedData = false) => createFirstRun({ storage: () => storage, hasSavedData });

const [claude, codex] = sampleOverview.cli;
const key = { name: "OPENAI_API_KEY", configured: true, source: "secrets.json", shadowedBy: null };
const overviewOf = (change) => ({ ...sampleOverview, configured: { provider: "openai", model: "gpt-sample", effort: null }, ...change });
const withApi = (entry) => overviewOf({ api: [{ provider: "openai", key, problem: null, ...entry }] });

test("the wizard shows on the first launch and not after it was completed", () => {
  const storage = memory();
  const first = launch(storage);
  assert.equal(first.begin(), true);
  first.complete();
  assert.equal(launch(storage, true).begin(), false);
  assert.deepEqual(JSON.parse(storage.getItem("onboarding_completed")), { version: 1, value: true });
});

test("a wizard that was left halfway shows again, even after Orbit saved other data", () => {
  const storage = memory();
  launch(storage).begin();
  assert.equal(launch(storage, true).begin(), true);
});

test("an Orbit that was used before the wizard existed does not show it", () => {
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

test("an API provider is ready only when agentd reports a key and no problem", () => {
  assert.deepEqual(readinessOf("openai", withApi({})), { state: "ready" });
  assert.deepEqual(readinessOf("openai", withApi({ problem: "openai has no API key" })), { state: "missing", reason: "openai has no API key" });
  assert.equal(readinessOf("openai", withApi({ key: { ...key, configured: false } })).state, "unknown");
  assert.equal(readinessOf("openai", withApi({ key: null })).state, "ready");
  assert.equal(readinessOf("openai", overviewOf({})).state, "unknown");
});

test("a signed-in CLI starts with the configured model, or else with its first one", () => {
  assert.equal(firstModelOf(claude, sampleOverview).name, "Fable");
  assert.equal(firstModelOf(claude, overviewOf({ configured: { provider: "claude-cli", model: "sonnet", effort: null } })).name, "Sonnet");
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

test("a key for a provider that agentd does not use leaves the notice", () => {
  const overview = overviewOf({ cli: [], api: [{ provider: "openai", key, problem: null }, { provider: "gemini", key, problem: null }] });
  assert.equal(lacksProvider(overview), false);
  assert.equal(lacksProvider({ ...overview, api: [{ provider: "openai", key: { ...key, configured: false }, problem: "openai has no API key" }, overview.api[1]] }), true);
});

test("a server that needs no key counts only when agentd is set to use it", () => {
  const ollama = { provider: "ollama", key: null, problem: null };
  const stock = overviewOf({ cli: [], api: [ollama] });
  assert.equal(lacksProvider(stock), true);
  assert.equal(lacksProvider({ ...stock, configured: { provider: "ollama", model: "llama", effort: null } }), false);
});

test("a CLI that does not say whether it is signed in counts only when chat uses it", () => {
  const silent = { cli: [{ ...claude, signedIn: null }], api: undefined };
  const configured = overviewOf({ ...silent, configured: { provider: "claude-cli", model: "opus", effort: null } });
  assert.equal(lacksProvider(configured), false);
  assert.equal(lacksProvider(overviewOf(silent)), true);
  assert.equal(lacksProvider(overviewOf(silent), { provider: "claude-cli", model: "opus" }), false);
});

test("a new Orbit starts with the configured model when it can answer, or else with a signed-in CLI", () => {
  const signedIn = { ...claude, signedIn: true };
  const startsWith = (overview) => startingModel(overview)?.provider;
  assert.equal(startsWith({ ...withApi({}), cli: [signedIn] }), "openai");
  assert.equal(startsWith({ ...withApi({ problem: "openai has no API key" }), cli: [signedIn] }), "claude-cli");
  assert.equal(startsWith({ ...withApi({ problem: "openai has no API key" }), cli: [{ ...claude, signedIn: false }] }), undefined);
});

test("a new Orbit does not pass over a configured CLI that is silent about its sign-in", () => {
  const cli = [{ ...claude, signedIn: null }, { ...codex, path: "/usr/bin/codex", signedIn: true, models: claude.models }];
  const overview = overviewOf({ cli, api: undefined, configured: { provider: "claude-cli", model: "opus", effort: null } });
  assert.equal(startingModel(overview), undefined);
});
