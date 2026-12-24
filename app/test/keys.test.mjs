import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createProviders } = await load("/src/core/providers/store.ts");
const { createSampleProviders, sampleOverview } = await load("/src/core/providers/sample.ts");

const KEY = "fake-key-for-tests-only";
const troubleOf = (error) => error.message;
const none = { name: "OPENAI_API_KEY", configured: false, source: null, shadowedBy: null };
const openai = (key, problem = null) => ({ provider: "openai", key: { ...none, ...key }, problem });
const saved = openai({ configured: true, source: "secrets.json" });
const overviewWith = (...api) => ({ ...sampleOverview, api });

test("a saved key shows as a status, and a deleted one shows as missing", async () => {
  const sent = [];
  const providers = createProviders({
    ...createSampleProviders(),
    providerOverview: async () => overviewWith(openai({}, "openai has no API key"), { provider: "ollama", key: null, problem: null }),
    saveProviderKey: async (...input) => (sent.push(input), saved),
    deleteProviderKey: async () => openai({}),
  }, troubleOf);
  await providers.load();
  await providers.saveKey("openai", KEY);
  assert.deepEqual(sent, [["openai", KEY]]);
  assert.deepEqual(providers.get().overview.api, [saved, { provider: "ollama", key: null, problem: null }]);
  assert.ok(!JSON.stringify(providers.get()).includes(KEY));
  await providers.deleteKey("openai");
  assert.equal(providers.get().overview.api[0].key.configured, false);
});

test("an overview that was asked for before a save does not undo it", async () => {
  let answer;
  const providers = createProviders({
    ...createSampleProviders(),
    providerOverview: () => new Promise((resolve) => (answer = resolve)),
    saveProviderKey: async () => saved,
  }, troubleOf);
  const loading = providers.load();
  await providers.saveKey("openai", KEY);
  answer(overviewWith(openai({})));
  await loading;
  assert.deepEqual(providers.get().overview.api, [saved]);
});

test("a refused key changes nothing", async () => {
  const providers = createProviders({
    ...createSampleProviders(),
    providerOverview: async () => overviewWith(openai({})),
    saveProviderKey: async () => { throw new Error("must have at least 8 characters"); },
  }, troubleOf);
  await providers.load();
  await assert.rejects(providers.saveKey("openai", "short"), /at least 8/);
  assert.deepEqual(providers.get().overview.api, [openai({})]);
});

test("the browser reports no keys and saves none", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  assert.equal(providers.get().overview.api, undefined);
  await assert.rejects(providers.saveKey("openai", KEY), (error) => !error.message.includes(KEY));
});
