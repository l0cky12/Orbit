import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");

const { asksForPlan, defaultFor, planOf, plansToKeep, sizeOf, whyPicked } = await load("/src/core/providers/defaults.ts");
const { choose } = await load("/src/core/providers/catalog.ts");
const { startingModel } = await load("/src/core/providers/readiness.ts");
const { sampleOverview } = await load("/src/core/providers/sample.ts");

const ALL = ["low", "medium", "high", "extra_high", "max"];
const listed = (ids) => ids.map((id) => ({ id, name: id, efforts: ALL, defaultEffort: null }));
/* What each program listed on 2026-12-30. */
const MODELS = {
  "claude-cli": ["claude-opus-5-6", "claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5"],
  "codex-cli": ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna", "gpt-5.5"],
  "grok-cli": ["grok-4.7", "grok-4.7-build-fast", "grok-4.6", "grok-4.5"],
  "opencode-cli": ["opencode/big-pickle", "opencode/deepseek-v4.1-flash-free"],
};
const cliOf = (provider, change = {}) => ({
  ...sampleOverview.cli.find((each) => each.provider === provider), path: `/usr/bin/${provider}`, problem: null, signedIn: true, plan: null, usesApiKey: false, models: listed(MODELS[provider]), ...change,
});
const stock = { provider: "anthropic", model: "claude-opus-5-6", effort: "medium", isStock: true };
const noKey = { name: "ANTHROPIC_API_KEY", configured: false, source: null, shadowedBy: null };
const overviewOf = (cli, api = []) => ({ configured: stock, cli, api: [{ provider: "anthropic", key: noKey, problem: "no key", models: [], modelsProblem: null }, ...api] });
const apiOf = (provider, ids) => ({ provider, key: { ...noKey, configured: true, source: "secrets.json" }, problem: null, models: listed(ids), modelsProblem: null });
const pick = (overview, automatic = {}, disabled) => {
  const model = startingModel(overview, disabled, automatic);
  return model && [model.provider, model.selection.model, choose(model, model.pickedEffort ?? null)?.effort ?? null];
};

test("each subscription starts with a model that fits its plan", () => {
  const picks = (provider, plans) => plans.map((plan) => pick(overviewOf([cliOf(provider, { plan })])).slice(1).join(" "));
  assert.deepEqual(new Set(picks("claude-cli", ["pro", "max", "ultra", "team", "enterprise", null])), new Set(["claude-haiku-5-5 high"]));
  assert.deepEqual(new Set(picks("codex-cli", ["free", "go", "plus", "team", "business", "edu", "unheard-of", null])), new Set(["gpt-6.1-terra medium"]));
  assert.deepEqual(new Set(picks("codex-cli", ["pro", "promax", "Pro"])), new Set(["gpt-6.2-sol medium"]));
  assert.deepEqual(picks("grok-cli", ["SuperGrok", "SuperGrok Plus", null]), ["grok-4.7 medium", "grok-4.7 high", "grok-4.7 medium"]);
  const free = listed(MODELS["opencode-cli"]).map((model) => ({ ...model, efforts: [] }));
  assert.deepEqual(pick(overviewOf([cliOf("opencode-cli", { signedIn: false, worksSignedOut: true, models: free })])), ["opencode-cli", "opencode/big-pickle", null]);
});

test("a free ChatGPT plan that lists only the smallest model gets it", () => {
  assert.deepEqual(pick(overviewOf([cliOf("codex-cli", { plan: "free", models: listed(["gpt-6-luna"]) })])), ["codex-cli", "gpt-6-luna", "high"]);
});

test("a service that bills each use starts with a model that costs little", () => {
  const picks = Object.entries({
    anthropic: ["claude-opus-5-6", "claude-haiku-5-5"], openai: ["gpt-6.3-astra", "gpt-6.1-terra"], xai: ["grok-4.7"], gemini: ["gemini-4-carbon", "gemini-helium"],
    openrouter: ["openai/gpt-6.3-astra", "anthropic/claude-haiku-5.5"],
  }).map(([provider, ids]) => pick({ configured: stock, cli: [], api: [apiOf(provider, ids)] })[1]);
  assert.deepEqual(picks, ["claude-haiku-5-5", "gpt-6.1-terra", "grok-4.7", "gemini-helium", "anthropic/claude-haiku-5.5"]);
});

test("a server with unknown models starts with the first one, and says that nothing is known about it", () => {
  const overview = { configured: stock, cli: [], api: [apiOf("openai-compatible", ["my-model", "other"])] };
  assert.equal(pick(overview)[1], "my-model");
  assert.equal(defaultFor("openai-compatible", listed(["my-model"]), null), null);
  assert.match(whyPicked("openai-compatible", "This server", overview), /doesn't know these models yet/);
});

test("a level that the model does not have is left to the model", () => {
  const models = [{ id: "claude-haiku-5-5", name: "Haiku", efforts: ["low"], defaultEffort: null }];
  assert.deepEqual(defaultFor("claude-cli", models, "pro"), { id: "claude-haiku-5-5", effort: null });
});

test("a model that is turned off is passed over, and a configured one that somebody chose wins", () => {
  const cli = [cliOf("claude-cli", { plan: "pro" })];
  assert.equal(pick(overviewOf(cli), {}, ["claude-cli:claude-haiku-5-5"])[1], "claude-sonnet-5-5");
  const chosen = { ...overviewOf(cli), configured: { provider: "claude-cli", model: "claude-fable-5-2", effort: "low", isStock: false } };
  assert.equal(startingModel(chosen, [], {}).name, "claude-fable-5-2");
});

test("without the new mark, the pick stays the first model as before", () => {
  assert.equal(startingModel(overviewOf([cliOf("claude-cli", { plan: "pro" })])).selection.model, "claude-opus-5-6");
});

test("the provider that the user set up answers, and another one that is added later does not take over", () => {
  const both = overviewOf([cliOf("claude-cli", { plan: "max" }), cliOf("codex-cli", { plan: "plus" })], [apiOf("ollama", ["a:1b", "b:4b"])]);
  assert.equal(pick(both, { setUp: { provider: "codex-cli" } })[0], "codex-cli");
  assert.equal(pick(both, { setUp: { provider: "claude-cli" } })[0], "claude-cli");
  assert.deepEqual(pick(both, { setUp: { provider: "ollama", model: "b:4b" } }).slice(0, 2), ["ollama", "b:4b"]);
  assert.equal(pick(both, { setUp: { provider: "ollama", model: "deleted" } })[1], "a:1b");
  const signedOut = overviewOf([cliOf("claude-cli", { signedIn: false }), cliOf("codex-cli", { plan: "plus" })]);
  assert.equal(pick(signedOut, { setUp: { provider: "claude-cli" } })[0], "codex-cli");
});

test("a setup without a model picks one that is listed, not the configured one that is missing", () => {
  const overview = { configured: stock, cli: [], api: [apiOf("anthropic", ["claude-haiku-5-5"])] };
  assert.deepEqual(pick(overview, { setUp: { provider: "anthropic" } }), ["anthropic", "claude-haiku-5-5", "high"]);
});

test("the plan of the account wins over the user's answer, and an API key means that no plan pays", () => {
  const planWith = (change, plans) => planOf("codex-cli", overviewOf([cliOf("codex-cli", change)]), plans);
  assert.equal(planWith({ plan: "plus" }, { "codex-cli": "pro" }), "plus");
  assert.equal(planWith({ plan: null }, { "codex-cli": "pro" }), "pro");
  assert.equal(planWith({ plan: null, usesApiKey: true }, { "codex-cli": "pro" }), null);
  assert.equal(planWith({ plan: null }), null);
});

test("Skydocked asks for the plan only when it is unknown and changes the model", () => {
  const asks = (provider, change, plans) => asksForPlan(provider, overviewOf([cliOf(provider, change)]), plans);
  assert.equal(asks("codex-cli", {}), true);
  assert.equal(asks("codex-cli", { plan: "plus" }), false);
  assert.equal(asks("codex-cli", {}, { "codex-cli": "unsure" }), false);
  assert.equal(asks("codex-cli", { usesApiKey: true }), false);
  assert.equal(asks("codex-cli", { signedIn: false }), false);
  assert.equal(asks("codex-cli", { models: listed(["gpt-6-luna"]) }), false);
  assert.equal(asks("claude-cli", {}), false);
  assert.equal(asks("opencode-cli", {}), false);
});

test("a plan is kept while a provider is silent, and replaced when it changes", () => {
  const seen = overviewOf([cliOf("codex-cli", { plan: "pro" })]);
  assert.deepEqual(plansToKeep(seen, { "grok-cli": "plus" }), { "grok-cli": "plus", "codex-cli": "pro" });
  assert.equal(plansToKeep(seen, { "codex-cli": "pro" }), null);
  assert.equal(plansToKeep(overviewOf([cliOf("codex-cli")]), { "codex-cli": "pro" }), null);
  assert.equal(pick(overviewOf([cliOf("codex-cli")]), { plans: { "codex-cli": "pro" } })[1], "gpt-6.2-sol");
});

test("the reason names the plan only when it is known, and says when an API key pays", () => {
  const why = (provider, change, plans) => whyPicked(provider, "Codex", overviewOf([cliOf(provider, change)]), plans);
  assert.match(why("codex-cli", { plan: "plus" }), /your Plus plan last/);
  assert.match(why("codex-cli", { plan: "prolite" }), /Your Pro plan has room for this stronger model/);
  assert.doesNotMatch(why("codex-cli", {}, { "codex-cli": "unsure" }), /unsure|plan/i);
  assert.match(why("codex-cli", { usesApiKey: true }), /API key on this computer, not with your subscription/);
  assert.equal(sizeOf("codex-cli", "unheard-of"), "small");
});
