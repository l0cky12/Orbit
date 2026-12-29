import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { markdownOf, resendOf } = await load("/src/components/chat/resend.ts");
const { plainText } = await load("/src/core/text.ts");

const said = (id, from, md, more) => ({ id, kind: "text", from, md, ...more });
const question = said("u1", "user", "Plan the **trip**");
const answer = said("b1", "bot", "# Trip\n\nTake the train.");
const followUp = said("u2", "user", "And the `hotel`?", { replyTo: "Trip" });
const lastAnswer = said("b2", "bot", "Near the harbour.");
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
  assert.equal(resendOf([question, files, answer], "b1"), null);
});

test("a message that is not in the chat offers nothing", () => {
  assert.equal(resendOf(chat, "gone"), null);
});
