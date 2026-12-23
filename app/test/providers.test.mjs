import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { choose, currentOf, modelsOf, selectionOf } = await load("/src/core/providers/catalog.ts");
const { createProviders, waitingLogins } = await load("/src/core/providers/store.ts");
const { createSampleProviders, sampleOverview } = await load("/src/core/providers/sample.ts");

const troubleOf = (error) => error.message;
const modelNamed = (name) => modelsOf(sampleOverview).find((model) => model.name === name);
const cliOf = (providers, provider) => providers.get().overview.cli.find((cli) => cli.provider === provider);
const loginWith = (change) => ({
  state: "pending", method: "browser", url: null, code: null, acceptsCode: false, error: null, startedAt: "2026-12-01T09:00:00.000Z", ...change,
});
const withLogin = (provider, login) => ({
  ...sampleOverview,
  cli: sampleOverview.cli.map((cli) => (cli.provider === provider ? { ...cli, login } : cli)),
});

test("a level the next model lacks falls back to the default of that model", () => {
  assert.equal(choose(modelNamed("Opus"), "max").effort, "max");
  assert.equal(choose(modelNamed("GPT Sample"), "max").effort, "medium");
  assert.equal(choose(modelNamed("GPT Sample mini"), "max").effort, "low");
});

test("the model and its level go to agentd together, without the name", () => {
  assert.deepEqual(selectionOf(choose(modelNamed("Opus"), null)), { provider: "claude-cli", model: "opus", effort: "medium" });
  const plain = { ...modelNamed("Opus"), efforts: [], defaultEffort: null };
  assert.deepEqual(selectionOf(choose(plain, "high")), { provider: "claude-cli", model: "opus" });
});

test("the configured model needs no selection", () => {
  const configured = modelNamed("claude-opus-5-6");
  assert.equal(choose(configured, "high"), null);
  assert.deepEqual(currentOf(undefined, sampleOverview), { key: configured.key, provider: "anthropic", name: "claude-opus-5-6", effort: "medium" });
});

test("a configured CLI model is listed once, and is chosen only for a level of its own", () => {
  const overview = { ...sampleOverview, configured: { provider: "claude-cli", model: "opus", effort: null } };
  const rows = modelsOf(overview).filter(({ key }) => key === "claude-cli:opus");
  assert.equal(rows.length, 1);
  assert.equal(currentOf(undefined, overview).name, "Opus");
  assert.equal(choose(rows[0], null), null);
  assert.deepEqual(selectionOf(choose(rows[0], "high")), { provider: "claude-cli", model: "opus", effort: "high" });
});

test("a saved choice has a name before the providers are read", () => {
  const choice = { provider: "claude-cli", model: "opus", name: "Opus", effort: "high" };
  assert.deepEqual(currentOf(choice, null), { key: "claude-cli:opus", provider: "claude-cli", name: "Opus", effort: "high" });
  assert.equal(currentOf(undefined, null), null);
});

test("a finished sign-in reads the providers again", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  assert.equal(cliOf(providers, "codex-cli").signedIn, false);
  await providers.start("codex-cli", "device");
  assert.deepEqual(waitingLogins(providers.get().overview), ["codex-cli"]);
  await providers.poll();
  assert.equal(cliOf(providers, "codex-cli").login.code, "SAMP-LE12");
  for (let checks = 0; checks < 4; checks += 1) await providers.poll();
  await providers.load();
  assert.equal(cliOf(providers, "codex-cli").signedIn, true);
  assert.deepEqual(waitingLogins(providers.get().overview), []);
});

test("a login that starts while the providers are read is not lost", async () => {
  let answer;
  const providers = createProviders({
    providerOverview: () => new Promise((resolve) => { answer = resolve; }),
    startLogin: async () => loginWith({}),
  }, troubleOf);
  const loading = providers.load();
  await providers.start("claude-cli", "browser");
  answer(sampleOverview);
  await loading;
  assert.equal(cliOf(providers, "claude-cli").login.state, "pending");
});

test("a check that was asked for before a cancel does not bring the sign-in back", async () => {
  let answer;
  const providers = createProviders({
    providerOverview: async () => withLogin("codex-cli", loginWith({})),
    loginStatus: () => new Promise((resolve) => { answer = resolve; }),
    cancelLogin: async () => loginWith({ state: "cancelled" }),
  }, troubleOf);
  await providers.load();
  const polling = providers.poll();
  await providers.cancel("codex-cli");
  answer(loginWith({ url: "https://example.com/late" }));
  await polling;
  assert.equal(cliOf(providers, "codex-cli").login.state, "cancelled");
});

test("a check that works again takes the trouble away", async () => {
  const answers = [() => Promise.reject(new Error("no answer")), async () => loginWith({ code: "SAMP-LE12" })];
  const providers = createProviders({
    providerOverview: async () => withLogin("codex-cli", loginWith({})),
    loginStatus: () => answers.shift()(),
  }, troubleOf);
  await providers.load();
  await providers.poll();
  assert.equal(providers.get().trouble, "no answer");
  await providers.poll();
  assert.equal(providers.get().trouble, null);
  assert.equal(cliOf(providers, "codex-cli").login.code, "SAMP-LE12");
});

test("nothing is polled when no sign-in waits", async () => {
  let polls = 0;
  const loginStatus = async () => { polls += 1; return null; };
  const providers = createProviders({ providerOverview: async () => sampleOverview, loginStatus }, troubleOf);
  await providers.load();
  await providers.poll();
  assert.equal(polls, 0);
});

test("a failed check keeps the last overview and shows the trouble", async () => {
  const answers = [async () => withLogin("codex-cli", loginWith({})), () => Promise.reject(new Error("agentd is not running"))];
  const providers = createProviders({
    providerOverview: () => answers.shift()(),
    loginStatus: () => Promise.reject(new Error("no answer")),
  }, troubleOf);
  await providers.load();
  await providers.poll();
  assert.equal(providers.get().trouble, "no answer");
  await providers.load();
  assert.equal(providers.get().trouble, "agentd is not running");
  assert.equal(providers.get().checking, false);
  assert.equal(providers.get().overview.cli.length, 2);
});
