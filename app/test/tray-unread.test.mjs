import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, focus, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

const follows = new Map();
const sent = [];
answers.follow = ({ botId, updates }) => void follows.set(botId, updates);
answers.sync_desktop = ({ desktop }) => void sent.push(desktop);
await openUsedWindow("");

const { core, currentBot, start } = await load("/src/ui/session.ts");
const { selectBot } = await load("/src/ui/actions.ts");
const { reportQuickChatRead, runMainWindow } = await load("/src/native/desktop.ts");

await start();
await runMainWindow();

const [first, second] = core.snapshot().bots.filter((bot) => !bot.hidden).map(({ id }) => id);
const unreadIn = (desktop, id) => desktop.bots.find((bot) => bot.id === id).unread;
const unread = (id) => unreadIn(sent.at(-1), id);

const seqs = new Map();
async function reply(botId) {
  const channel = follows.get(botId);
  const seq = seqs.get(botId) ?? 1;
  seqs.set(botId, seq + 3);
  const at = new Date().toISOString();
  const update = { kind: "events", events: [
    { seq: seq + 1, at, kind: "turn_started", turnId: `turn-${seq}`, text: "Hello" },
    { seq: seq + 2, at, kind: "assistant_message", content: [{ type: "text", text: "Hi" }] },
    { seq: seq + 3, at, kind: "turn_ended", status: "completed", reason: "" },
  ] };
  if (seq === 1) channel.onmessage({ kind: "opening", lastSeq: 0 });
  channel.onmessage(update);
  await settled();
}

async function readInQuickChat(botId) {
  reportQuickChatRead(botId);
  await settled();
}

async function startOn(botId) {
  await readInQuickChat(null);
  await focus(true);
  selectBot(second);
  selectBot(first);
  selectBot(botId);
  await settled();
  assert.equal(currentBot().id, botId);
  assert.deepEqual([unread(first), unread(second)], [false, false]);
}

test("a reply that somebody watches is not an alert", async () => {
  await startOn(first);
  await reply(first);
  assert.equal(unread(first), false);
});

test("a reply of the chosen Bot is an alert while Skydocked is in the background", async () => {
  await startOn(first);
  await focus(false);
  await reply(first);
  assert.equal(unread(first), true);
  await focus(true);
  assert.equal(unread(first), false);
});

test("opening another Bot keeps the alert", async () => {
  await startOn(first);
  await focus(false);
  await reply(first);
  selectBot(second);
  await focus(true);
  assert.equal(unread(first), true);
  selectBot(first);
  await settled();
  assert.equal(unread(first), false);
});

test("Mark as read removes the alert while Skydocked is in the background", async () => {
  await startOn(first);
  await focus(false);
  await reply(first);
  core.updateBot({ botId: first, patch: { unread: false } });
  await settled();
  assert.equal(unread(first), false);
});

test("a focus does not undo Mark as unread", async () => {
  await startOn(first);
  core.updateBot({ botId: first, patch: { unread: true } });
  await focus(false);
  await focus(true);
  assert.equal(unread(first), true);
});

test("a reply that somebody reads in Quick Chat is not an alert", async () => {
  await startOn(first);
  await focus(false);
  await reply(second);
  assert.equal(unread(second), true);
  await readInQuickChat(second);
  assert.equal(unread(second), false);
  const before = sent.length;
  await reply(second);
  assert.ok(sent.slice(before).every((desktop) => !unreadIn(desktop, second)));
  await readInQuickChat(null);
  await reply(second);
  assert.equal(unread(second), true);
});

test("a Quick Chat that closed without a word does not hide the next alert", async () => {
  await startOn(first);
  await readInQuickChat(second);
  await focus(true);
  await reply(second);
  assert.equal(unread(second), true);
});

test("a slow tray update cannot replace a newer one", async () => {
  await startOn(first);
  const shown = [];
  const usual = answers.sync_desktop;
  answers.sync_desktop = async ({ desktop }) => {
    const unread = unreadIn(desktop, second);
    if (unread) await settled();
    shown.push(unread);
  };
  core.updateBot({ botId: second, patch: { unread: true } });
  await Promise.resolve();
  core.updateBot({ botId: second, patch: { unread: false } });
  await settled();
  await settled();
  answers.sync_desktop = usual;
  assert.deepEqual(shown, [true, false]);
});
