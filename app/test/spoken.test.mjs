import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
const { currentBot, start, view } = await load("/src/ui/session.ts");
const { firstCleanup } = await load("/src/core/voice/cleanup.ts");
const { dropSpoken, prepareSpoken, tidySpoken } = await load("/src/ui/spoken.ts");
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
