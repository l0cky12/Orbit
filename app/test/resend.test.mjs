import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { markdownOf, resendOf } = await load("/src/components/chat/resend.ts");
const { plainText } = await load("/src/core/text.ts");

const said = (id, from, md, more) => ({ id, kind: "text", from, md, ...more });
const question = said("u1", "user", "Plan the **trip**", { turnId: "one" });
const answer = said("b1", "bot", "# Trip\n\nTake the train.", { turnId: "one" });
const followUp = said("u2", "user", "And the `hotel`?", { replyTo: "Trip", turnId: "two" });
const lastAnswer = said("b2", "bot", "Near the harbour.", { turnId: "two" });
const chat = [question, answer, followUp, lastAnswer];

test("Copy as Markdown copies the source of a text message", () => {
  const md = "## Plan\n\n- **one**\n- `two`\n\n```js\nrun()\n```";
  assert.equal(markdownOf(said("b1", "bot", md)), md);
});

test("Copy preserves inline code inside emphasis and literal punctuation in prose", () => {
  const md = "*Use `x * y` now* with C# and https://example.test/#intro";
  assert.equal(plainText(said("b1", "bot", md)), "Use x * y now with C# and https://example.test/#intro");
});

test("Copy keeps the indentation of the first line of a code block", () => {
  const code = "    if x > 0:\n        return x ** 2";
  assert.equal(plainText(said("b1", "bot", "```python\n" + code + "\n```")), code);
});

test("Copy keeps exponent operators on separate lines alongside bold text", () => {
  const md = "x ** 2\ny ** 3\n**Important**";
  assert.equal(plainText(said("b1", "bot", md)), "x ** 2\ny ** 3\nImportant");
});

test("a card has no Markdown source", () => {
  assert.equal(markdownOf({ id: "t1", kind: "tool", title: "Read it", app: "page" }), null);
});

test("Send again repeats the Markdown of any user message", () => {
  assert.deepEqual(resendOf(chat, "u1"), { label: "Send again", text: "Plan the **trip**" });
});

test("Ask again on the last reply repeats the user message before it, with its quote", () => {
  assert.deepEqual(resendOf(chat, "b2"), { label: "Ask again", text: "> Trip\n\nAnd the `hotel`?" });
});

test("an earlier reply offers nothing", () => {
  assert.equal(resendOf(chat, "b1"), null);
});

test("Ask again skips the cards and notes around the last reply", () => {
  const items = [question, { id: "t1", kind: "tool", title: "Read it", app: "page" }, answer, { id: "n1", kind: "note", text: "Stopped" }];
  assert.deepEqual(resendOf(items, "b1"), { label: "Ask again", text: "Plan the **trip**" });
});

test("a message that starts with a typed blockquote is copied and sent again as it was stored in agentd", () => {
  const text = "> Keep **this** line\n\nDiscuss the quote.";
  const { items } = addEvents(emptyChat, [{ seq: 2, at: "2026-12-01T09:00:00Z", kind: "turn_started", turnId: "turn-2", text }]);
  const item = items.at(-1);
  assert.equal(markdownOf(item), text);
  assert.equal(resendOf(items, item.id).text, text);
});

test("Ask again is gone once a newer reply arrives", () => {
  assert.equal(resendOf(chat.slice(0, 2), "b1").label, "Ask again");
  assert.equal(resendOf(chat, "b1"), null);
});

test("a reply to no message, or to files, offers nothing", () => {
  const files = { id: "f1", kind: "files", from: "user", items: [{ name: "plan.pdf" }] };
  assert.equal(resendOf([answer], "b1"), null);
  assert.equal(resendOf([{ ...question, turnId: "earlier" }, files, answer], "b1"), null);
});

test("a message that is not in the chat offers nothing", () => {
  assert.equal(resendOf(chat, "gone"), null);
});

const event = (seq, kind, turnId, more) => ({ seq, at: "2026-12-01T09:00:00Z", kind, turnId, ...more });
const reply = (seq, turnId) => event(seq, "assistant_message", turnId, { content: [{ type: "text", text: "Done" }] });

test("Ask again follows the originating turn across out-of-order replies and queued follow-ups", () => {
  const first = addEvents(emptyChat, [
    event(1, "turn_started", "a", { text: "A" }),
    event(2, "turn_started", "b", { text: "B" }),
    reply(3, "b"), event(4, "turn_ended", "b", { status: "completed" }),
    reply(5, "a"), event(6, "turn_ended", "a", { status: "completed" }),
  ]);
  assert.deepEqual(resendOf(first.items, "t5"), { label: "Ask again", text: "A" });
  const waiting = addEvents(first, [
    event(7, "chat_pending", "next", { text: "> Done\n\nFollow up" }),
    event(8, "turn_started", "other", { text: "Different" }),
  ]);
  const { items } = addEvents(waiting, [
    event(9, "turn_started", "next", { text: "> Done\n\nFollow up" }), reply(10, "next"),
  ]);
  assert.deepEqual(items.filter(item => item.turnId === "next").map(item => item.id), ["t7", "t10"]);
  assert.deepEqual(resendOf(items, "t10"), { label: "Ask again", text: "> Done\n\nFollow up" });
});

test("Ask again refuses missing or ambiguous turn associations", () => {
  const prompt = event(1, "turn_started", "a", { text: "A" });
  for (const events of [
    [prompt, reply(2, undefined)],
    [prompt, reply(2, "b")],
    [prompt, { ...prompt, seq: 2, text: "B" }, reply(3, "a")],
  ]) {
    const { items } = addEvents(emptyChat, events);
    assert.equal(resendOf(items, items.at(-1).id), null);
  }
});

test("neither side of a routing notice offers Reply or an inferred Ask again", async () => {
  const { canReply } = await load("/src/components/chat/resend.ts");
  const { items } = addEvents(emptyChat, [
    event(1, "turn_started", "a", { text: "A" }), reply(2, "a"),
    event(3, "chat_pending", "b", { text: "More" }),
    event(4, "chat_pending", "c", { text: "Which?", notice: "Which request?" }),
  ]);
  assert.equal(resendOf(items, "notice4"), null);
  assert.deepEqual(items.filter(item => canReply(item, true)).map(item => item.id), ["t1", "t2", "t3"]);

  openWindow("?freeze");
  globalThis.Element = class {};
  document.querySelectorAll = () => [];
  document.getElementById = () => ({});
  const { Messages } = await load("/src/components/chat/Messages.tsx");
  const { openMessageMenu } = await load("/src/components/chat/menus.tsx");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  for (const item of items.filter(item => item.kind === "text")) {
    const html = renderToStaticMarkup(createElement(Messages, { botId: "pip", items: [item] }));
    const expected = ["t1", "t2", "t3"].includes(item.id);
    assert.equal(html.includes('data-action="reply"'), expected);
    openMessageMenu({ x: 0, y: 0 }, "pip", item);
    assert.equal(overlays.get().menus[0].entries.some(entry => entry.label === "Reply"), expected);
  }
});

test("simulated messages retain their turn association after saving", async t => {
  const { createMock } = await load("/src/core/mock.ts");
  const { parseWorld } = await load("/src/core/saved.ts");
  let saved;
  const mock = createMock({ saved: { read: () => undefined, write: value => { saved = value; } }, delay: 0 });
  await mock.load();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mock.send({ botId: "pip", text: "Which train?" });
  t.mock.timers.tick(2000);
  await new Promise(resolve => setImmediate(resolve));
  const items = parseWorld(saved).conversations.pip;
  const answer = items.at(-1);
  assert.deepEqual(resendOf(items, answer.id), { label: "Ask again", text: "Which train?" });
});

test("copying emphasized prose preserves embedded literal operators", () => {
  for (const code of ["x * y", "x ** 2", "**bold**", "# heading", "a | b", "\uE000"]) {
    for (const emphasis of ["*", "**"]) {
      const md = emphasis + "Use `" + code + "` now" + emphasis;
      assert.equal(plainText(said("b1", "bot", md)), `Use ${code} now`, md);
    }
  }
});

test("copying fenced code preserves initial indentation and operators", () => {
  for (const indent of [" ", "    ", "\t", "\t  "]) {
    for (const expr of ["x ** 2", "a * b", "# comment"]) {
      const code = indent + expr + "\n" + indent + "return x";
      assert.equal(plainText(said("b1", "bot", "```python\n" + code + "\n```")), code);
    }
  }
});

test("copying multiple powers alongside bold prose keeps every exponent", () => {
  for (let count = 2; count <= 8; count++) {
    const powers = Array.from({ length: count }, (_, i) => `x ** ${i + 2}`).join("\n");
    assert.equal(plainText(said("b1", "bot", powers + "\n**Important**")), powers + "\nImportant");
  }
});

test("Ask again follows the original prompt for every completion order and replay split", () => {
  const prompts = ["a", "b", "c"].map((id, i) => event(i + 1, "turn_started", id, { text: "Ask " + id }));
  for (const order of ["abc", "acb", "bac", "bca", "cab", "cba"]) {
    const events = [...prompts, ...Array.from(order, (id, i) => reply(i + 4, id))];
    for (let split = 0; split <= events.length; split++) {
      const first = addEvents(emptyChat, events.slice(0, split));
      const { items } = addEvents(first, events.slice(split));
      assert.deepEqual(resendOf(items, "t6"), { label: "Ask again", text: "Ask " + order.at(-1) }, `${order} split ${split}`);
      assert.equal(resendOf(items, "t5"), null);
    }
  }
});
