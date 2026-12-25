import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, focus, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("?quick=palette");

const { core, currentBot, start } = await load("/src/ui/session.ts");
const { runQuickChat } = await load("/src/native/quick-chat.ts");
const { onQuickChatRead } = await load("/src/native/desktop.ts");

const reads = [];
onQuickChatRead((botId) => reads.push(botId));
await runQuickChat(start());
await settled();

const [first, second] = core.snapshot().bots.filter((bot) => !bot.hidden).map(({ id }) => id);
const reported = () => reads.splice(0);

test("a new Quick Chat replaces what the one before it reported", () => {
  assert.deepEqual(reported(), [null]);
});

test("the list of Bots reads nobody", async () => {
  await emit("quick-chat-opened", null);
  await focus(true);
  assert.ok(currentBot());
  assert.deepEqual(reported(), []);
});

test("opening one Bot does not read the Bot before it", async () => {
  await emit("quick-chat-opened", first);
  await focus(false);
  assert.deepEqual(reported(), [first, null]);
  const opened = emit("quick-chat-opened", second);
  await focus(true);
  await opened;
  await focus(false);
  assert.deepEqual(reported(), [second, null]);
});

for (const [name, order] of [["first", [0, 1]], ["last", [1, 0]]]) {
  test(`of two quick openings only the newer one counts, also when the older one is ready ${name}`, async () => {
    const usual = answers.load_documents;
    const ready = [];
    answers.load_documents = () => new Promise((done) => ready.push(() => done({})));
    await emit("quick-chat-opened", first);
    await emit("quick-chat-opened", second);
    await focus(true);
    for (const at of order) {
      ready[at]();
      await settled();
    }
    answers.load_documents = usual;
    assert.equal(currentBot().id, second);
    await focus(false);
    assert.deepEqual(reported(), [second, null]);
  });
}
