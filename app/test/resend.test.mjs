import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { markdownOf, resendOf } = await load("/src/components/chat/resend.ts");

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

test("a card has no Markdown source", () => {
  assert.equal(markdownOf({ id: "t1", kind: "tool", title: "Read it", app: "page" }), null);
});

test("Send again repeats the Markdown of any user message", () => {
  assert.deepEqual(resendOf(chat, "u1"), { label: "Send again", message: { text: "Plan the **trip**" } });
});

test("Ask again on the last reply repeats the user message before it, with its quote", () => {
  assert.deepEqual(resendOf(chat, "b2"), { label: "Ask again", message: { text: "And the `hotel`?", replyTo: "b1" } });
});

test("an earlier reply offers nothing", () => {
  assert.equal(resendOf(chat, "b1"), null);
});

test("Ask again skips the cards and notes around the last reply", () => {
  const items = [question, { id: "t1", kind: "tool", title: "Read it", app: "page" }, answer, { id: "n1", kind: "note", text: "Stopped" }];
  assert.deepEqual(resendOf(items, "b1"), { label: "Ask again", message: { text: "Plan the **trip**" } });
});

test("a quote goes to the newest earlier message with that first line", () => {
  const items = [answer, said("b2", "bot", "Trip\n\nor the bus"), followUp, said("b3", "bot", "Trip")];
  assert.equal(resendOf(items, "u2").message.replyTo, "b2");
});

test("a quote of a message that is gone is left out", () => {
  assert.deepEqual(resendOf([followUp], "u2").message, { text: "And the `hotel`?" });
});

test("a reply to no message, or to files, offers nothing", () => {
  const files = { id: "f1", kind: "files", from: "user", items: [{ name: "plan.pdf" }] };
  assert.equal(resendOf([answer], "b1"), null);
  assert.equal(resendOf([question, files, answer], "b1"), null);
});

test("a message that is not in the chat offers nothing", () => {
  assert.equal(resendOf(chat, "gone"), null);
});
