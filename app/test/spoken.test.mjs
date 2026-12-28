import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
const { currentBot, start, view } = await load("/src/ui/session.ts");
const { firstCleanup } = await load("/src/core/voice/cleanup.ts");
const { finishDictation } = await load("/src/ui/actions.ts");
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
