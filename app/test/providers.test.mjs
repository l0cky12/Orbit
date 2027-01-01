import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

const { brandsIn, choose, currentOf, nameOf, enabledOf, listedKeyOf, modelsOf, selectionOf, shortNameOf, whyEmpty, brandOf } = await load("/src/core/providers/catalog.ts");
const { createProviders, isWaiting } = await load("/src/core/providers/store.ts");
const { createSampleProviders, sampleOverview } = await load("/src/core/providers/sample.ts");

globalThis.location = new URL("http://skydocked.test/");
globalThis.window = globalThis;
globalThis.requestAnimationFrame = () => 0;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const { openDocument } = await load("/src/lib/storage.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");
const { findModel, providers, sampleProviders } = await load("/src/ui/models.ts");
const { view } = await load("/src/ui/session.ts");

const troubleOf = (error) => error.message;
const modelWith = (key) => modelsOf(sampleOverview).find((model) => model.key === key);
const cliOf = (providers, provider) => providers.get().overview.cli.find((cli) => cli.provider === provider);
const loginWith = (change) => ({
  state: "pending", method: "browser", url: null, code: null, acceptsCode: false, error: null, startedAt: "2026-12-01T09:00:00.000Z", ...change,
});
const withCli = (provider, change) => ({
  ...sampleOverview,
  cli: sampleOverview.cli.map((cli) => (cli.provider === provider ? { ...cli, ...change } : cli)),
});
const withLogin = (provider, login) => withCli(provider, { login });
const installWith = (change) => ({ state: "pending", output: "", error: null, startedAt: "2026-12-01T09:00:00.000Z", ...change });
const withInstall = (provider, run, change) => withCli(provider, { install: { command: "npm install", run }, ...change });
const settled = () => new Promise((resolve) => { setTimeout(resolve); });

test("a level the next model lacks falls back to the default of that model", () => {
  const fewer = { ...modelWith("codex-cli:gpt-6.2-sol"), efforts: ["low", "medium"] };
  assert.equal(choose(modelWith("claude-cli:claude-opus-5-6"), "max").effort, "max");
  assert.equal(choose(fewer, "max").effort, "low");
  assert.equal(choose(modelWith("openrouter:z-ai/glm-5.4"), "max").effort, "medium");
});

test("the model and its level go to agentd together, without the name", () => {
  const astra = modelWith("codex-cli:gpt-6.3-astra");
  assert.deepEqual(selectionOf(choose(astra, null)), { provider: "codex-cli", model: "gpt-6.3-astra", effort: "medium" });
  const plain = { ...astra, efforts: [], defaultEffort: null };
  assert.deepEqual(selectionOf(choose(plain, "high")), { provider: "codex-cli", model: "gpt-6.3-astra" });
});

test("the configured model needs no selection until it gets a level of its own", () => {
  const configured = modelWith("anthropic:claude-opus-5-6");
  assert.equal(choose(configured, null), null);
  assert.deepEqual(selectionOf(choose(configured, "high")), { provider: "anthropic", model: "claude-opus-5-6", effort: "high" });
  assert.deepEqual(currentOf(undefined, sampleOverview), { key: configured.key, provider: "anthropic", name: "Claude Opus 5.6", effort: "medium" });
});

test("a configured model is listed once, and stays in the list when its provider does not name it", () => {
  const configuredAs = (model) => ({ ...sampleOverview, configured: { provider: "claude-cli", model, effort: null } });
  const rows = (model) => modelsOf(configuredAs(model)).filter(({ key }) => key === `claude-cli:${model}`);
  assert.equal(rows("claude-opus-5-6").length, 1);
  assert.equal(currentOf(undefined, configuredAs("claude-opus-5-6")).name, "Opus 5.6");
  assert.deepEqual(rows("claude-other").map(({ name, selection }) => [name, selection]), [["claude-other", null]]);
});

test("a configured Claude family is the row of its version, so that one switch hides it", () => {
  const overview = { ...sampleOverview, configured: { provider: "claude-cli", model: "opus", effort: null } };
  const models = modelsOf(overview);
  assert.deepEqual(models.filter(({ isConfigured }) => isConfigured).map(({ key }) => key), ["claude-cli:claude-opus-5-6"]);
  assert.equal(models.length, modelsOf(sampleOverview).length);
  assert.equal(currentOf(undefined, overview).name, "Opus 5.6");
});

test("a saved choice has a name before the providers are read", () => {
  const choice = { provider: "claude-cli", model: "claude-opus-5-6", name: "Opus 5.6", effort: "high" };
  assert.deepEqual(currentOf(choice, null), { key: "claude-cli:claude-opus-5-6", provider: "claude-cli", name: "Opus 5.6", effort: "high" });
  assert.equal(currentOf(undefined, null), null);
});

test("a choice that an older Skydocked saved gets the versioned name and keeps its model and level", () => {
  const old = { provider: "claude-cli", model: "opus", name: "Opus", effort: "high" };
  assert.deepEqual(currentOf(old, sampleOverview), { key: "claude-cli:claude-opus-5-6", provider: "claude-cli", name: "Opus 5.6", effort: "high" });
  assert.deepEqual(selectionOf(old), { provider: "claude-cli", model: "opus", effort: "high" });
});

test("a favorite that an older Skydocked saved is still a favorite of the versioned model", () => {
  const models = modelsOf(sampleOverview);
  assert.equal(listedKeyOf("claude-cli:opus", models), "claude-cli:claude-opus-5-6");
  assert.equal(listedKeyOf("claude-cli:claude-opus-5-6", models), "claude-cli:claude-opus-5-6");
  assert.equal(listedKeyOf("codex-cli:opus", models), "codex-cli:opus");
});

test("a name loses the maker in front and keeps its version", () => {
  assert.equal(shortNameOf("Anthropic: Claude Opus 5.6"), "Claude Opus 5.6");
  assert.equal(shortNameOf("ollama/qwen2.5:0.5b"), "qwen2.5:0.5b");
  assert.equal(shortNameOf("GPT-6.3-Astra"), "GPT-6.3-Astra");
});

test("the models of an API are listed beside those of the CLIs", () => {
  assert.deepEqual(selectionOf(choose(modelWith("ollama:qwen2.5:0.5b"), null)), { provider: "ollama", model: "qwen2.5:0.5b" });
  assert.equal(modelWith("openrouter:anthropic/claude-opus-5.6").name, "Anthropic: Claude Opus 5.6");
});

test("a model that is switched off leaves the list, and still runs while it is chosen", () => {
  const key = "claude-cli:claude-opus-5-6";
  const models = modelsOf(sampleOverview);
  const enabled = enabledOf(models, [key]);
  assert.equal(enabled.length, models.length - 1);
  assert.ok(!enabled.some((model) => model.key === key));
  const chosen = choose(modelWith(key), "max");
  const current = currentOf(chosen, sampleOverview);
  assert.deepEqual(current, { key, provider: "claude-cli", name: "Opus 5.6", effort: "max" });
  assert.equal(models.find((model) => model.key === current.key).efforts.length, 5);
});

test("the models that are switched off are still off after a save and a reload", () => {
  const kept = new Map();
  const storage = {
    getItem: (name) => kept.get(name) ?? null,
    setItem: (name, value) => { kept.set(name, value); },
    removeItem: (name) => { kept.delete(name); },
  };
  const open = () => openDocument({ storage: () => storage, key: "skydocked", version: 1, parse: parseView, onTrouble: assert.fail });
  const disabledModels = ["claude-cli:claude-opus-5-6", "ollama:qwen2.5:0.5b"];
  open().write({ ...firstView, prefs: { ...firstView.prefs, disabledModels } });
  assert.deepEqual(open().read().prefs.disabledModels, disabledModels);
  open().write(firstView);
  assert.equal(open().read().prefs.disabledModels, undefined);
});

test("an empty provider says why", () => {
  const why = (provider, overview = sampleOverview) => whyEmpty(brandOf(provider), overview);
  assert.equal(why("grok-cli"), "Grok is not installed. No xAI API key is saved.");
  assert.equal(why("gemini"), "Gemini did not accept the API key.");
  const problem = "This is OpenCode 1.2.3, and Skydocked needs OpenCode 2.";
  assert.equal(why("opencode-cli", withCli("opencode-cli", { path: "/usr/bin/opencode", problem })), `${problem} No OpenCode Zen API key is saved.`);
});

test("a finished sign-in reads the providers again", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  assert.equal(cliOf(providers, "codex-cli").signedIn, false);
  await providers.start("codex-cli", "device");
  assert.equal(isWaiting(providers.get().overview), true);
  await providers.poll();
  assert.equal(cliOf(providers, "codex-cli").login.code, "SAMP-LE12");
  for (let checks = 0; checks < 4; checks += 1) await providers.poll();
  await providers.load();
  assert.equal(cliOf(providers, "codex-cli").signedIn, true);
  assert.equal(isWaiting(providers.get().overview), false);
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

test("each startup retry clears the previous error until the provider check settles", async () => {
  for (const failures of [1, 2, 5]) {
    let attempts = 0;
    const providers = createProviders({
      providerOverview: async () => {
        if (++attempts <= failures) throw new Error(`agentd is not running (${attempts})`);
        return sampleOverview;
      },
    }, troubleOf);
    for (let i = 1; i <= failures + 1; i++) {
      const retry = providers.load();
      assert.equal(providers.get().checking, true);
      assert.equal(providers.get().trouble, null);
      await retry;
      assert.equal(providers.get().checking, false);
      assert.equal(providers.get().trouble, i <= failures ? `agentd is not running (${i})` : null);
    }
    assert.deepEqual(providers.get().overview, sampleOverview);
  }
});

test("an overview stays marked as out of date from a failed check until the next one that works", async () => {
  const answers = [async () => sampleOverview, async () => { throw new Error("no answer"); }, async () => sampleOverview];
  const providers = createProviders({ providerOverview: () => answers.shift()() }, troubleOf);
  await providers.load();
  assert.equal(providers.get().isStale, false);
  await providers.load();
  assert.equal(providers.get().isStale, true);
  const again = providers.load();
  assert.deepEqual([providers.get().trouble, providers.get().isStale], [null, true]);
  await again;
  assert.equal(providers.get().isStale, false);
});

test("a sign-in that is still polled does not hide that the last check failed", async () => {
  const answers = [async () => withLogin("codex-cli", loginWith({})), () => Promise.reject(new Error("agentd is not running"))];
  const providers = createProviders({ providerOverview: () => answers.shift()(), loginStatus: async () => loginWith({}) }, troubleOf);
  await providers.load();
  await providers.load();
  await providers.poll();
  assert.equal(providers.get().trouble, "agentd is not running");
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
  const { checkedAt } = providers.get();
  assert.ok(checkedAt > 0);
  await providers.load();
  assert.equal(providers.get().checkedAt, checkedAt);
  assert.equal(providers.get().trouble, "agentd is not running");
  assert.equal(providers.get().checking, false);
  assert.equal(providers.get().overview.cli.length, sampleOverview.cli.length);
});

test("a finished install goes straight into the sign-in that the CLI prefers", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  await providers.install("grok-cli");
  assert.equal(isWaiting(providers.get().overview), true);
  await providers.poll();
  assert.match(cliOf(providers, "grok-cli").install.run.output, /^npm verbose/);
  for (let checks = 0; checks < 4; checks += 1) await providers.poll();
  await settled();
  const { install, login, path } = cliOf(providers, "grok-cli");
  assert.equal(install.run.state, "completed");
  assert.equal(path, "/home/sample/.local/bin/grok");
  assert.equal(login.state, "pending");
  assert.equal(login.method, "device");
});

test("a failed install keeps its error and output, and can be tried again", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  await providers.install("opencode-cli");
  for (let checks = 0; checks < 3; checks += 1) await providers.poll();
  const { install, login } = cliOf(providers, "opencode-cli");
  assert.equal(install.run.state, "failed");
  assert.equal(install.run.error, "npm could not write to ~/.local.");
  assert.match(install.run.output, /EACCES/);
  assert.equal(login, null);
  assert.equal(isWaiting(providers.get().overview), false);
  await providers.install("opencode-cli");
  assert.deepEqual([cliOf(providers, "opencode-cli").install.run.state, cliOf(providers, "opencode-cli").install.run.error], ["pending", null]);
});

test("an older agentd that cannot install is still shown", async () => {
  const overview = withCli("grok-cli", { install: null, methods: [] });
  const providers = createProviders({ providerOverview: async () => overview }, troubleOf);
  await providers.load();
  assert.equal(isWaiting(providers.get().overview), false);
  assert.equal(cliOf(providers, "grok-cli").install, null);
});

test("a cancelled install stays cancelled and starts no sign-in", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  await providers.install("grok-cli");
  await providers.cancelInstall("grok-cli");
  await providers.poll();
  await settled();
  const { install, login } = cliOf(providers, "grok-cli");
  assert.equal(install.run.state, "cancelled");
  assert.equal(login, null);
});

test("a CLI that Skydocked cannot use after the install gets no sign-in", async () => {
  const answers = [
    withInstall("opencode-cli", installWith({})),
    withInstall("opencode-cli", installWith({ state: "completed" }), { path: "/usr/bin/opencode", problem: "Skydocked needs OpenCode 2." }),
  ];
  const providers = createProviders({
    providerOverview: async () => answers.shift() ?? assert.fail("read too often"),
    installStatus: async () => installWith({ state: "completed" }),
    startLogin: () => assert.fail("no sign-in was expected"),
  }, troubleOf);
  await providers.load();
  await providers.poll();
  await settled();
  assert.equal(cliOf(providers, "opencode-cli").problem, "Skydocked needs OpenCode 2.");
  assert.equal(providers.get().trouble, null);
});

test("a failed model list still lets a user pin the configured model to the sole account before changing defaults", async () => {
  const { configured } = sampleOverview;
  const api = sampleOverview.api.find(({ provider }) => provider === configured.provider);
  const sample = createSampleProviders({ configured, cli: [], api: [{ ...api, models: [], modelsProblem: "Server offline" }] });
  const providers = createProviders(sample, troubleOf);
  await providers.load();
  const overview = providers.get().overview;
  assert.deepEqual(overview.accounts.map(({ id }) => id), ["primary"]);
  const [model] = modelsOf(overview);
  assert.equal(choose(model, null), null);
  const pinned = choose(model, null, "primary");
  assert.deepEqual(pinned, { ...configured, name: configured.model, account: "primary" });
  const id = await providers.account(configured.provider, { action: "add", label: "Work", value: "sample-only" });
  await providers.account(configured.provider, { action: "default", id });
  assert.equal(providers.get().overview.accounts.find((account) => account.isDefault).id, id);
  const saved = parseView(JSON.parse(JSON.stringify({ ...firstView, prefs: { ...firstView.prefs, model: pinned } })));
  assert.deepEqual(selectionOf(saved.prefs.model), { ...configured, account: "primary" });
});

test("named accounts preserve the configured model and pin across a default change and reload", async () => {
  const sample = createSampleProviders();
  const providers = createProviders(sample, troubleOf);
  await providers.load();
  const before = modelsOf(providers.get().overview);
  const provider = "anthropic";
  const add = { action: "add", label: "Work", value: "example-only-key" };
  const id = await providers.account(provider, add);
  await assert.rejects(providers.account(provider, { ...add, label: "work" }), /different name/);
  await providers.account(provider, { action: "default", id });
  const configured = before.find((model) => model.isConfigured);
  const choice = choose(configured, null, id);
  assert.deepEqual(selectionOf(choose(configured, null, "")), { provider, model: "claude-opus-5-6", effort: "medium" });
  const saved = parseView(JSON.parse(JSON.stringify({ ...firstView, prefs: { ...firstView.prefs, model: choice } })));
  assert.deepEqual(selectionOf(saved.prefs.model), { provider, model: "claude-opus-5-6", account: id, effort: "medium" });
  await providers.account(provider, { action: "default", id: "primary" });
  await providers.account(provider, { action: "rename", id, label: "Studio" });
  await providers.load();
  const overview = providers.get().overview;
  assert.deepEqual(modelsOf(overview), before);
  assert.equal(overview.accounts.find((each) => each.id === id).label, "Studio");
  assert.equal(JSON.stringify(overview).includes(add.value), false);
  assert.equal(selectionOf(saved.prefs.model).account, id);
  await providers.account(provider, { action: "remove", id });
  assert.equal(providers.get().overview.accounts.some((each) => each.id === id), false);
});

test("two sign-ins to the same CLI can finish and cancel independently, and only the finished one becomes an account", async () => {
  const providers = createProviders(createSampleProviders(), troubleOf);
  await providers.load();
  const provider = "codex-cli";
  const start = (label) => providers.account(provider, { action: "add", label, method: "device" });
  const [one, two] = await Promise.all([start("Work"), start("Personal")]);
  await providers.account(provider, { action: "cancel", id: two });
  assert.equal(isWaiting(providers.get().overview), true);
  for (let i = 0; i < 5; i++) await providers.poll();
  await providers.load();
  const accounts = providers.get().overview.accounts.filter((each) => each.provider === provider);
  assert.deepEqual(accounts.map(({ id, isDefault, isNew }) => [id, isDefault, isNew]), [[one, true, false]]);
  assert.equal(accounts.some(({ id }) => id === two), false);
  assert.equal(isWaiting(providers.get().overview), false);
  assert.equal(cliOf(providers, provider).signedIn, true);
  assert.equal(providers.get().overview.connected.includes(provider), true);
  await providers.account(provider, { action: "remove", id: one });
  assert.equal(cliOf(providers, provider).signedIn, false);
  assert.equal(providers.get().overview.connected.includes(provider), false);
});

/** Starts a look for a model in which agentd reports on the configured provider, and the answer about all of them never comes. */
async function lookWith(cli, disabledModels = []) {
  providers.set({ overview: null, configured: null });
  view.set({ prefs: { ...view.get().prefs, picksModel: true, model: undefined, disabledModels } });
  const configured = { ...sampleOverview, configured: { provider: "claude-cli", model: null, effort: null }, api: [] };
  sampleProviders.providerOverview = (configuredOnly) =>
    configuredOnly ? Promise.resolve({ ...configured, cli: configured.cli.filter(({ provider }) => provider === "claude-cli").map((each) => ({ ...each, ...cli })) }) : new Promise(() => {});
  let isFound = false;
  void findModel().then(() => { isFound = true; });
  await settled();
  return isFound;
}

test("a message does not wait for the other providers when the configured one can answer", async () => {
  assert.equal(await lookWith({ signedIn: true }), true);
});

test("a message waits for every provider when the configured one cannot answer", async () => {
  assert.equal(await lookWith({ signedIn: false }), false);
});

test("a message waits for every provider when the user turned off each model of the configured one", async () => {
  const off = ["claude-cli:", ...modelsOf(sampleOverview).filter(({ provider }) => provider === "claude-cli").map(({ key }) => key)];
  assert.equal(await lookWith({ signedIn: true }, off), false);
});

const kiro = {
  provider: "acp-kiro", name: "Kiro", path: null, version: null, problem: null, models: [], signedIn: null, worksSignedOut: false, login: null, methods: ["device"], usesApiKey: false,
  install: { command: "npm install kiro", run: null }, brand: "kiro", description: "The Kiro coding agent", website: null, isCustom: false, keyName: "Kiro API key",
};

test("ways to reach the same product share a brand, and the names come from agentd", () => {
  const names = brandsIn(sampleOverview, ["ollama-cloud", "zai", "groq", "claude-cli", "ollama", "acp-gemini", "anthropic", "nobody"]).map(({ name }) => name);
  assert.deepEqual(names, ["Anthropic", "Gemini", "Ollama", "Groq", "Z.ai (GLM)"]);
  assert.equal(nameOf("acp-pi-acp", sampleOverview), "Pi");
  assert.equal(brandOf("kiro", sampleOverview).name, "Kiro");
  assert.equal(brandOf("groq"), undefined);
});

test("an agent is listed with the other programs, and signs in to an account once it is installed", async () => {
  const run = { state: "pending", output: "", error: null, startedAt: "2026-12-01T09:00:00.000Z" };
  const { takesAgents: _, ...old } = { ...sampleOverview, cli: [], accounts: [] };
  const actions = [];
  let agent = kiro;
  const providers = createProviders({
    providerOverview: async () => ({ ...old, agents: [agent] }),
    startInstall: async () => run,
    installStatus: async () => ({ ...run, state: "completed" }),
    startLogin: () => assert.fail("an agent has no sign-in outside an account"),
    providerAccount: async (provider, action) => { actions.push([provider, action]); return { id: "one", login: loginWith({ method: "device" }) }; },
  }, troubleOf);
  await providers.load();
  assert.equal(providers.get().overview.takesAgents, true);
  assert.equal(cliOf(providers, "acp-kiro").agent.keyName, "Kiro API key");
  await providers.install("acp-kiro");
  agent = { ...kiro, path: "/agents/kiro", signedIn: false };
  await providers.poll();
  await settled();
  assert.deepEqual(actions, [["acp-kiro", { action: "add", method: "device" }]]);
  assert.equal(providers.get().overview.accounts[0].login.state, "pending");
});

test("the offline sample exposes every hosted integration with the daemon key name and brand", async () => {
  const { HOSTED, labelOf } = await load("/@fs/" + new URL("../../src/hosted-providers.ts", import.meta.url).pathname);
  for (const [id, entry] of Object.entries(HOSTED)) {
    const api = sampleOverview.api.find(({ provider }) => provider === id);
    assert.equal(api?.key?.name, entry.keyName, id);
    assert.equal(brandOf(id, sampleOverview).id, labelOf(id).brand, id);
  }
});

test("discovering a named API account only queries that account and leaves the default list intact", async () => {
  const calls = [];
  const models = [{ id: "server-model", name: "Server model", efforts: [] }];
  const providers = createProviders({
    providerOverview: async () => sampleOverview,
    providerAccount: async (provider, action) => {
      calls.push({ provider, action });
      return { id: action.id, login: null, ...(action.id === "work" && { models }) };
    },
  }, troubleOf);
  await providers.load();
  const before = providers.get().overview;
  assert.deepEqual(calls, []);
  assert.deepEqual(await providers.accountModels("openai-compatible", "work"), models);
  assert.deepEqual(calls, [{ provider: "openai-compatible", action: { action: "check", id: "work" } }]);
  await assert.rejects(providers.accountModels("openai-compatible", "other"), /model list/i);
  assert.equal(providers.get().overview, before);
});

test("a configured compatible server still accepts API keys locally and in an authorized remote workspace", async () => {
  const { AccountDirectory } = await load("/src/components/dialogs/provider-accounts.tsx");
  const first = "openai-compatible";
  const api = sampleOverview.api.find(({ provider }) => provider === first);
  const key = { name: "CUSTOM_KEY", configured: false, source: null, shadowedBy: null };
  const overview = { ...sampleOverview, accounts: [], api: [{ ...api, key }] };
  for (const home of [false, true]) {
    const html = renderToStaticMarkup(createElement(AccountDirectory, { first, overview, home, checking: false }));
    assert.ok(html.includes("Add API key"), home ? "remote workspace" : "local");
    assert.equal(html.includes("Add named account"), !home);
    assert.ok(!html.includes("Server address"));
  }
});
