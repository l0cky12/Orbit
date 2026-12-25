import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createFirstRun } = await load("/src/components/onboarding/first-run.ts");
const { firstModelOf, readinessOf } = await load("/src/components/onboarding/readiness.ts");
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
