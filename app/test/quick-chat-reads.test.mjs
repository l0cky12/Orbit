import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, focus, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

const ready = ({ updates }) => updates.onmessage({ kind: "opening", lastSeq: 0 });
answers.follow = ready;
let visible;
answers.looking_at = ({ botId }) => void (visible = botId);
await openUsedWindow("?quick=palette");

const { core, currentBot, start, view } = await load("/src/ui/session.ts");
const { savedPart } = await load("/src/ui/state.ts");
const { runQuickChat, setTalking, stepBot } = await load("/src/native/quick-chat.ts");
const { canReadAloud } = await load("/src/components/chat/reading.ts");
const { onQuickChatRead } = await load("/src/native/desktop.ts");

const reads = [];
onQuickChatRead((botId) => reads.push(botId));
await runQuickChat(start());
await settled();

const world = core.inspect();
const roster = world.bots;
const [first, second] = roster.filter((bot) => !bot.hidden).map(({ id }) => id);
const saved = (bots) => ({ skydocked: JSON.stringify({ version: 1, value: { world: { ...world, bots }, view: savedPart(view.get()) } }) });
const made = (id) => ({ ...roster[0], id, name: "Made" });
const reported = () => reads.splice(0);

test("a new Quick Chat replaces what the one before it reported", () => {
  assert.deepEqual(reported(), [null]);
});

test("the list of Bots reads nobody", async () => {
  await emit("quick-chat-opened", null);
  await focus(true);
  assert.ok(currentBot());
  assert.equal(visible, null);
  stepBot(1);
  assert.equal(visible, null);
  assert.deepEqual(reported(), []);
});

test("returning to the list or blurring stops suppressing notices", async () => {
  await emit("quick-chat-opened", first);
  assert.equal(visible, first);
  setTalking(false);
  assert.equal(visible, null);
  setTalking(true);
  assert.equal(visible, first);
  await focus(false);
  assert.equal(visible, null);
  assert.deepEqual(reported(), [first, null, first, null]);
  setTalking(false);
  await focus(true);
});

test("opening one Bot does not read the Bot before it", async () => {
  for (const [from, to] of [[first, second], [second, first]]) {
    await emit("quick-chat-opened", from);
    await focus(true);
    await focus(false);
    assert.deepEqual(reported(), [from, null]);
    const opened = emit("quick-chat-opened", to);
    await focus(true);
    await opened;
    await focus(false);
    assert.deepEqual(reported(), [to, null]);
  }
});

for (const [name, take] of [["first", "shift"], ["last", "pop"]]) {
  test(`of two quick openings only the newer one counts, also when the older one is ready ${name}`, async () => {
    const usual = answers.load_documents;
    const { id } = made(`made-${name}`);
    let disk = saved(roster);
    const reading = [];
    answers.load_documents = () => {
      const text = disk;
      return new Promise((done) => reading.push(() => done(text)));
    };
    await emit("quick-chat-opened", first);
    disk = saved([...roster, made(id)]);
    await emit("quick-chat-opened", id);
    await focus(true);
    while (reading.length > 0) {
      reading[take]()();
      await settled();
    }
    answers.load_documents = usual;
    assert.equal(currentBot().id, id);
    await focus(false);
    assert.deepEqual(reported(), [id, null]);
  });
}

test("a Bot is read when its conversation is on the screen, not before", async () => {
  const usual = answers.load_documents;
  let update;
  answers.follow = ({ updates }) => void (update = updates.onmessage);
  answers.load_documents = () => saved([...roster, made("late")]);
  await emit("quick-chat-opened", "late");
  await focus(true);
  assert.equal(currentBot().id, "late");
  assert.equal(visible, null);
  assert.deepEqual(reported(), []);

  const connected = answers.desktop_status;
  answers.desktop_status = () => ({ agentd: { state: "unavailable", reason: "it stopped" } });
  await emit("desktop-changed");
  assert.deepEqual(reported(), []);
  answers.desktop_status = connected;
  await emit("desktop-changed");
  assert.deepEqual(reported(), []);

  update({ kind: "opening", lastSeq: 0 });
  await settled();
  assert.deepEqual(reported(), ["late"]);
  answers.follow = ready;
  answers.load_documents = usual;
});

test("Quick Chat does not read aloud, because its page is not told when its window hides", () => {
  assert.equal(canReadAloud(), false);
});
