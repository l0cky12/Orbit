import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
const { core, start, view } = await load("/src/ui/session.ts");
const { client } = await load("/src/components/multi-agent/client.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { deleteBot } = await load("/src/ui/actions.ts");
const { parseWorld } = await load("/src/core/saved.ts");

test("chat creation survives startup, slow saves, concurrent edits and replay", async () => {
  const pip = { id: "bot-pip", name: "Pip", about: "Drafts replies.", instructions: "Draft but never send.", sessionId: "s1" };
  const jo = { ...pip, id: "bot-jo", name: "Jo", sessionId: "s2" };
  const syncs = [];
  const follows = new Map();
  let saved;
  let saving;
  let reply = { created: [pip] };
  let sent;
  answers.multi_agent = ({ action }) => {
    if (action.kind === "listRooms") return { rooms: [], pendingBots: true };
    if (action.kind !== "syncAgents") return {};
    syncs.push(action.bots);
    return reply;
  };
  answers.follow = ({ botId, updates }) => {
    const emit = channel(updates);
    follows.set(botId, emit);
    emit({ kind: "opening", lastSeq: 0 });
  };
  answers.save_document = async ({ key, text }) => {
    if (key !== "skydocked") return;
    await saving;
    saved = JSON.parse(text).value;
  };
  answers.send_message = (message) => { sent = message; };
  answers.forget_bot = () => {};
  await start();
  view.set({ prefs: { ...view.get().prefs, picksModel: false } });
  const original = view.get().selected;
  await runMainWindow();
  await settled();
  assert.equal(syncs.length, 2);
  assert.equal(follows.has(pip.id), true);
  assert.equal(parseWorld(saved.world).bots.find(({ id }) => id === pip.id).instructions, pip.instructions);
  assert.equal(syncs[1].find(({ id }) => id === pip.id).about, pip.about);

  const emit = follows.get(original);
  let seq = 0;
  const events = (...batch) => emit({ kind: "events", events: batch.map((event) => ({ ...event, seq: ++seq, at: new Date().toISOString() })) });
  const call = { kind: "tool_call", tool: "create_bot", callId: "make", input: { name: "Jo" }, access: "safe" };
  const result = { kind: "tool_result", callId: "make", status: "ok", output: "Created" };
  events({ kind: "turn_started", text: "Make Jo", turnId: "t1" }, { ...call, callId: "failed" }, { ...result, callId: "failed", status: "error" });
  events(call, { ...result, callId: "other" });
  await settled();
  assert.equal(syncs.length, 2);

  const sync = Promise.withResolvers();
  reply = sync.promise;
  events(result);
  await settled();
  assert.equal(syncs.length, 3);
  assert.deepEqual(syncs[2], syncs[1]);
  core.updateBot({ botId: pip.id, patch: { name: "Edited" } });
  const disk = Promise.withResolvers();
  saving = disk.promise;
  sync.resolve({ created: [jo, pip, jo] });
  await settled();
  assert.equal(syncs.length, 3);
  assert.equal(follows.has(jo.id), true);
  assert.equal(view.get().selected, original);
  assert.ok(core.snapshot().conversations[original].items.some((item) => item.md === "Make Jo"));
  disk.resolve();
  await settled();
  assert.equal(syncs.length, 4);
  assert.equal(syncs[3].filter(({ id }) => id === jo.id).length, 1);
  assert.equal(syncs[3].find(({ id }) => id === pip.id).name, "Edited");
  assert.equal(parseWorld(saved.world).bots.find(({ id }) => id === jo.id).name, "Jo");
  core.send({ botId: jo.id, text: "Draft a reply" });
  assert.equal(sent.botId, jo.id);
  assert.match(sent.instructions, /Draft but never send/);

  await deleteBot(jo.id);
  emit({ kind: "cleared" });
  emit({ kind: "opening", lastSeq: seq + 2 });
  events(call, result);
  await settled();
  assert.equal(core.snapshot().bots.some(({ id }) => id === jo.id), false);
  assert.equal(saved.world.bots.some(({ id }) => id === jo.id), false);

  reply = { created: [{ ...pip, id: "bot-room", name: "Room bot", sessionId: "room-chat" }] };
  await client.rooms();
  await settled();
  assert.equal(follows.has("bot-room"), true);
  assert.equal(saved.world.bots.find(({ id }) => id === "bot-room").name, "Room bot");
});
