import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
const { currentBot, start, view } = await load("/src/ui/session.ts");
const { firstCleanup } = await load("/src/core/voice/cleanup.ts");
const { cancelDictation, finishDictation, startDictation } = await load("/src/ui/actions.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { dropSpoken, prepareSpoken, tidySpoken } = await load("/src/ui/spoken.ts");
const { sharedWords } = await load("/src/ui/shared-words.ts");
answers.follow = ({ updates }) => updates.onmessage({ kind: "opening", lastSeq: 0 });
await start();

const held = () => {
  let release;
  const promise = new Promise((resolve) => (release = resolve));
  return { promise, release };
};

test("the first dictation waits for the shared dictionary", async () => {
  const words = held();
  answers.list_dictionary = () => words.promise;
  prepareSpoken();
  const spoken = tidySpoken(currentBot().id, "we use typescript");
  await settled();
  words.release(["TypeScript"]);
  assert.equal(await spoken, "we use TypeScript");
});

test("the first dictation has its words when the settings ask again and fail", async () => {
  const lists = [];
  answers.list_dictionary = () => new Promise((resolve, reject) => lists.push({ resolve, reject }));
  prepareSpoken();
  void sharedWords.load();
  const spoken = tidySpoken(currentBot().id, "ask ada lovelace");
  await settled();
  lists[1].reject("agentd is stopped");
  await settled();
  lists[0].resolve(["Ada Lovelace"]);
  assert.equal(await spoken, "ask Ada Lovelace");
  assert.equal(sharedWords.get().trouble, "agentd is stopped");
});

test("a new recording cannot start before the text of the last one is written", async () => {
  const words = held();
  answers.list_dictionary = () => words.promise;
  view.set({ recording: "simulated", drafts: {} });
  prepareSpoken();
  finishDictation();
  assert.equal(view.get().recording, "writing");
  finishDictation();
  words.release([]);
  await settled();
  assert.equal(view.get().recording, null);
  assert.equal(view.get().drafts[currentBot().id], "Could you put together a short plan for the launch week?");
});

test("cleanup gets the dictionary words that were said, and no other", async () => {
  const sent = [];
  answers.clean_transcript = ({ spoken }) => (sent.push(spoken), spoken.transcript);
  answers.list_dictionary = () => ["Secret Project", "Ann", "A Skydocked Plan"];
  view.set({ prefs: { ...view.get().prefs, dictionary: ["TypeScript", "Dr. Private", "SkydockedPlan"], cleanup: { ...firstCleanup, on: true } } });
  prepareSpoken();
  await tidySpoken(currentBot().id, "the annual type script and a skydocked plan");
  assert.deepEqual(sent.map(({ transcript, words }) => ({ transcript, words })), [{ transcript: "the annual TypeScript and A Skydocked Plan", words: ["TypeScript", "A Skydocked Plan"] }]);
});

test("a dictation that is cancelled before the cleanup model is known sends nothing", async () => {
  const sent = [];
  answers.clean_transcript = ({ spoken }) => void sent.push(spoken);
  view.set({ prefs: { ...view.get().prefs, picksModel: true, cleanup: { ...firstCleanup, on: true } } });
  const lookup = held();
  answers.provider_overview = () => lookup.promise;
  const spoken = tidySpoken(currentBot().id, "a private thought");
  await settled();
  dropSpoken();
  lookup.release({ configured: { provider: "xai", model: "m" }, cli: [], api: [] });
  assert.equal(await spoken, null);
  assert.deepEqual(sent, []);
});

test("inherited cleanup discovers providers while listening but respects a later explicit choice", async () => {
  const lookup = held();
  let probes = 0;
  const sent = [];
  answers.provider_overview = () => {
    probes++;
    return lookup.promise;
  };
  answers.list_dictionary = () => [];
  answers.finish_dictation = () => "hello";
  answers.clean_transcript = ({ spoken }) => (sent.push(spoken), "Hello.");
  view.set({ recording: null, drafts: {}, prefs: { ...view.get().prefs, picksModel: true, cleanup: { ...firstCleanup, on: true } } });
  startDictation();
  await settled();
  assert.equal(view.get().recording, "listening");
  assert.equal(probes, 1);
  assert.deepEqual(sent, []);
  const model = { provider: "ollama", model: "qwen3:1.7b", name: "Qwen" };
  view.set({ prefs: { ...view.get().prefs, cleanup: { ...firstCleanup, on: true, model } } });
  finishDictation();
  await settled();
  assert.equal(view.get().recording, null);
  assert.deepEqual(sent.map(({ selection }) => selection), [{ provider: model.provider, model: model.model }]);
  lookup.release({ configured: { provider: "xai", model: "m" }, cli: [], api: [] });
  await settled();
  assert.equal(probes, 1);
});

test("listening prepares the chosen cleanup without any of the draft, and only when cleanup is on", async () => {
  const prepared = [];
  answers.prepare_cleanup = ({ cleanup }) => void prepared.push(cleanup);
  answers.list_dictionary = () => [];
  const model = { provider: "claude-cli", model: "claude-opus-5-6", name: "Opus" };
  const id = currentBot().id;
  const choose = (cleanup) => view.set({ recording: null, drafts: { [id]: "Private draft" }, prefs: { ...view.get().prefs, picksModel: true, cleanup } });
  const listen = async () => {
    startDictation();
    await settled();
    cancelDictation();
  };
  choose({ ...firstCleanup, on: true, model, instructions: "custom", custom: "Write in French." });
  await listen();
  assert.deepEqual(prepared, [{ instructions: "Write in French.", selection: { provider: model.provider, model: model.model } }]);
  choose({ ...firstCleanup, on: false, model });
  await listen();
  assert.equal(prepared.length, 1);
});

function setupCleanup(draft) {
  const id = currentBot().id;
  const cleanup = { ...firstCleanup, on: true, model: { provider: "openai", model: "small", name: "Small" } };
  view.set({ recording: null, drafts: { [id]: draft }, prefs: { ...view.get().prefs, dictionary: [], cleanup } });
  answers.list_dictionary = () => ["TypeScript"];
  answers.finish_dictation = () => "we use type script";
  return id;
}

test("a late cleanup cannot overwrite a newer dictation or end its cleanup", async () => {
  const id = setupCleanup("Notes:");
  const first = held();
  const second = held();
  const sent = [];
  answers.clean_transcript = ({ spoken }) => {
    sent.push(spoken);
    return sent.length === 1 ? first.promise : second.promise;
  };
  startDictation();
  finishDictation();
  await settled();
  assert.equal(sent.length, 1);
  cancelDictation();
  startDictation();
  finishDictation();
  finishDictation();
  await settled();
  assert.deepEqual(sent.map(({ draft }) => draft), ["Notes:", "Notes:"]);
  first.release("Discard me.");
  await settled();
  assert.equal(view.get().recording, "cleaning");
  assert.equal(view.get().drafts[id], "Notes:");
  view.set({ drafts: { [id]: "Updated notes: " } });
  second.release("We use TypeScript.");
  await settled();
  assert.equal(view.get().recording, null);
  assert.equal(view.get().drafts[id], "Updated notes: We use TypeScript.");
});

test("failed cleanup appends dictionary-corrected text once and explains the fallback", async (t) => {
  const { getElementById } = document;
  t.after(() => {
    delete document.querySelectorAll;
    document.getElementById = getElementById;
  });
  document.querySelectorAll = () => [];
  document.getElementById = (id) => id === "overlays" ? {} : null;
  const id = setupCleanup("Notes:");
  answers.clean_transcript = () => { throw new Error("Model unavailable"); };
  startDictation();
  finishDictation();
  finishDictation();
  await settled();
  assert.equal(view.get().recording, null);
  assert.equal(view.get().drafts[id], "Notes: we use TypeScript");
  assert.equal(overlays.get().toast?.text, "Added without cleanup. Model unavailable");
});
