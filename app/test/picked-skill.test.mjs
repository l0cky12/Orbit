import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}), querySelector: () => null });
answers.follow = ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 });
const sent = [];
answers.send_message = ({ text, skill }) => void sent.push({ text, skill });

const { core, start, view } = await load("/src/ui/session.ts");
const { selectBot, sendMessage, writeMessage, writeWithSkill } = await load("/src/ui/actions.ts");
const { withSkill } = await load("/src/core/skills/pick.ts");
await start();
view.set({ prefs: { ...view.get().prefs, picksModel: false } });
const botId = core.createBot({ name: "Sam", color: "purple", shape: "crest" });
selectBot(botId);
await settled();

const pick = (slug, text) => writeWithSkill(botId, withSkill(text, slug), slug);
const send = async () => {
  sendMessage(view.get().drafts[botId]);
  await settled();
  return sent.splice(0);
};

test("a skill picked in a menu goes with its message, and only with that one", async () => {
  pick("weekly-report", "");
  writeMessage(botId, "Use the weekly-report skill: what shipped?");
  assert.deepEqual(await send(), [{ text: "Use the weekly-report skill: what shipped?", skill: "weekly-report" }]);
  writeMessage(botId, "Use the weekly-report skill: and now?");
  assert.deepEqual(await send(), [{ text: "Use the weekly-report skill: and now?", skill: undefined }]);
});

test("words that the user typed or pasted pick no skill", async () => {
  pick("weekly-report", "what shipped?");
  writeMessage(botId, "");
  writeMessage(botId, "Use the weekly-report skill: pasted");
  assert.equal((await send())[0].skill, undefined);
  pick("weekly-report", "what shipped?");
  writeMessage(botId, "Use the meeting-notes skill: pasted");
  assert.equal((await send())[0].skill, undefined);
});

test("another pick replaces the first", async () => {
  pick("weekly-report", "what shipped?");
  pick("meeting-notes", view.get().drafts[botId]);
  assert.deepEqual(await send(), [{ text: "Use the meeting-notes skill: what shipped?", skill: "meeting-notes" }]);
});
