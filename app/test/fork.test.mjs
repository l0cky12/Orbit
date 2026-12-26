import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { forkName } = await load("/src/core/fork.ts");
const { createMock } = await load("/src/core/mock.ts");
const { createNative } = await load("/src/native/core.ts");

const at = "2026-12-01T09:00:00Z";
const HISTORY = [
  { seq: 2, at, kind: "turn_started", turnId: "turn-1", text: "Save it" },
  { seq: 3, at, kind: "tool_call", callId: "call-1", tool: "write_file", input: { path: "notes.md" }, access: "needs_approval" },
  { seq: 4, at, kind: "waiting_approval", callId: "call-1", reason: "Changes a file" },
  { seq: 5, at, kind: "approval_decided", callId: "call-1", decision: "approve" },
  { seq: 6, at, kind: "tool_started", callId: "call-1" },
  { seq: 7, at, kind: "tool_result", callId: "call-1", status: "ok", output: "Saved" },
  { seq: 8, at, kind: "assistant_message", content: [{ type: "text", text: "It is saved" }] },
  { seq: 9, at, kind: "turn_ended", status: "completed", reason: "" },
];

async function openMock() {
  let written;
  const saved = { read: () => written, write: (world) => (written = structuredClone(world)) };
  const core = createMock({ saved, delay: 0 });
  await core.load();
  return { core, saved };
}

async function openNative(forkBot) {
  const follows = new Map();
  const core = createNative({
    shell: { follow: async (botId, onUpdate) => void follows.set(botId, onUpdate), forkBot },
    saved: { read: () => undefined, write() {} },
    onTrouble: assert.fail,
    onNews() {},
    onTurnEnded() {},
  });
  await core.load();
  const show = (botId, events) => {
    follows.get(botId)({ kind: "opening", lastSeq: events.at(-1).seq });
    follows.get(botId)({ kind: "events", events });
  };
  const bot = core.snapshot().bots[0];
  show(bot.id, HISTORY);
  return { core, bot, show };
}

const itemsOf = (core, id) => core.snapshot().conversations[id].items;
const withoutIds = (items) => items.map(({ id: _, ...item }) => item);

test("a fork has a name that no other Bot has and that the dialogs accept", () => {
  assert.equal(forkName("Pip", ["Pip"]), "Pip (fork)");
  assert.equal(forkName("Pip", ["Pip", "Pip (fork)"]), "Pip (fork 2)");
  assert.equal(forkName("Pip (fork 2)", ["Pip (fork)", "Pip (fork 2)"]), "Pip (fork 3)");
  assert.equal(forkName("P".repeat(40), []), `${"P".repeat(33)} (fork)`);
  assert.equal(forkName(`${"P".repeat(32)}\u{1F600}`, []), `${"P".repeat(32)} (fork)`);
});

test("a fork ends at the chosen message, and the original stays as it was", async () => {
  const { core } = await openMock();
  const bot = core.snapshot().bots.find(({ id }) => itemsOf(core, id).filter(({ kind }) => kind === "text").length > 2);
  const original = structuredClone(itemsOf(core, bot.id));
  const end = original.findIndex(({ kind }) => kind === "text") + 1;

  const id = await core.forkBot({ botId: bot.id, itemId: original[end - 1].id });
  assert.deepEqual(withoutIds(itemsOf(core, id)), withoutIds(original.slice(0, end)));
  core.send({ botId: id, text: "Only in the fork" });
  assert.equal(itemsOf(core, id).at(-1).md, "Only in the fork");
  core.stop(id);

  assert.deepEqual(itemsOf(core, bot.id), original);
  assert.deepEqual(core.snapshot().bots.find((other) => other.id === bot.id), bot);
});

test("a fork keeps the instructions and the model of the Bot, and leaves its section", async () => {
  const { core } = await openMock();
  const [{ id: botId }] = core.snapshot().bots;
  const selection = { provider: "openai", model: "gpt-secret" };
  core.moveBot({ botId, section: "Work" });
  core.updateBot({ botId, patch: { instructions: "Answer in rhyme.", selection } });
  const id = await core.forkBot({ botId, itemId: itemsOf(core, botId).at(-1).id });
  const fork = core.snapshot().bots.find((bot) => bot.id === id);
  assert.deepEqual([fork.instructions, fork.selection, fork.section], ["Answer in rhyme.", selection, undefined]);
});

test("a fork is still there after a reload", async () => {
  const { core, saved } = await openMock();
  const { id: botId, name } = core.snapshot().bots[0];
  const id = await core.forkBot({ botId, itemId: itemsOf(core, botId).at(-1).id });
  const again = createMock({ saved, delay: 0 });
  await again.load();
  assert.equal(again.snapshot().bots.find((bot) => bot.id === id).name, `${name} (fork)`);
  assert.deepEqual(itemsOf(again, id), itemsOf(core, id));
});

test("a fork of a message that is gone makes no Bot", async () => {
  const { core } = await openMock();
  const { bots } = core.snapshot();
  await assert.rejects(core.forkBot({ botId: bots[0].id, itemId: "gone" }), /no longer in the conversation/);
  assert.equal(core.snapshot().bots, bots);
});

test("the desktop app asks agentd for the copy and shows what agentd has", async () => {
  const asked = [];
  const { core, bot, show } = await openNative(async (fork) => void asked.push(fork));
  const original = itemsOf(core, bot.id);
  const ids = [];
  for (const { id: itemId } of original.slice(1)) ids.push(await core.forkBot({ botId: bot.id, itemId }));
  assert.deepEqual(asked.map((fork) => fork.at), [{ seq: 2 }, { callId: "call-1", started: false }, { callId: "call-1", started: true }, { seq: 8 }]);
  assert.deepEqual(asked.map(({ botId, forkId }) => [botId, forkId]), ids.map((id) => [bot.id, id]));
  assert.equal(asked[0].title, `${bot.name} (fork)`);

  show(ids[0], [HISTORY[0], { seq: 3, at, kind: "turn_ended", status: "completed", reason: "" }]);
  assert.equal(itemsOf(core, ids[0]).at(-1).md, "Save it");
  assert.equal(itemsOf(core, bot.id), original);
});

test("two forks at once get two names, and a refused fork gives its name back", async () => {
  const asked = [];
  const { core, bot } = await openNative((fork) => new Promise((resolve, reject) => asked.push({ ...fork, resolve, reject })));
  const forks = [0, 1].map(() => core.forkBot({ botId: bot.id, itemId: "t2" }));
  assert.deepEqual(asked.map(({ title }) => title), [`${bot.name} (fork)`, `${bot.name} (fork 2)`]);
  asked[0].reject(new Error("agentd is not running"));
  asked[1].resolve();
  await Promise.allSettled(forks);
  core.forkBot({ botId: bot.id, itemId: "t2" });
  assert.equal(asked[2].title, `${bot.name} (fork)`);
});

test("a fork that agentd refuses makes no Bot", async () => {
  const { core, bot } = await openNative(() => Promise.reject(new Error("the session is still working on the last message")));
  const { bots } = core.snapshot();
  await assert.rejects(core.forkBot({ botId: bot.id, itemId: "t2" }), /still working/);
  assert.equal(core.snapshot().bots, bots);
});
