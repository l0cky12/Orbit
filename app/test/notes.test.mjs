import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { newAnnouncements } = await load("/src/core/text.ts");

const at = new Date(Date.UTC(2026, 11, 1, 9)).toISOString();
const numbered = (events) => events.map((event, index) => ({ at, turnId: "turn", ...event, seq: index + 1 }));
const asked = (turnId = "turn") => ({ kind: "turn_started", turnId, text: "Where did they land?" });
const said = (text, tools = [], turnId = "turn") => ({
  kind: "assistant_message", turnId, content: [{ type: "text", text }, ...tools.map((name) => ({ type: "tool_use", id: name, name, input: {} }))],
});
const used = (tool, access = "safe", turnId = "turn") => [
  { kind: "tool_call", turnId, callId: `${turnId}-${tool}`, tool, input: {}, access },
  ...(access === "needs_approval" ? [{ kind: "waiting_approval", turnId, callId: `${turnId}-${tool}`, reason: "It changes a file." }]
    : [{ kind: "tool_result", turnId, callId: `${turnId}-${tool}`, status: "ok", output: "ok" }]),
];
const ended = (status = "completed", turnId = "turn") => ({ kind: "turn_ended", turnId, status, reason: "No quota." });
const steps = (count, turnId = "turn") => Array.from({ length: count }, (_, i) => [said(`Note ${i + 1}. I'll check the next map.`, ["read_file"], turnId), ...used("read_file", "safe", turnId)]).flat();
const replies = ({ items }) => items.filter(({ kind, from }) => kind === "text" && from === "bot").map(({ md }) => md);

/** Builds the chat in one batch and after a reconnect at every event, and checks that all agree. */
function chatOf(events) {
  const all = numbered(events);
  const whole = addEvents(emptyChat, all);
  for (let split = 1; split < all.length; split++) {
    assert.deepEqual(addEvents(addEvents(emptyChat, all.slice(0, split)), all.slice(split)), whole);
  }
  return whole;
}

test("a turn with eight notes shows only its answer", () => {
  const events = [asked(), ...steps(8), said("They landed at Kujukuri."), ended()];
  assert.deepEqual(replies(chatOf(events)), ["They landed at Kujukuri."]);
  const working = addEvents(emptyChat, numbered(events.slice(0, -2)));
  assert.deepEqual(replies(working), []);
  assert.equal(working.status.state, "working");
});

test("an answer beside a saved fact or a question is shown at once", () => {
  for (const tool of ["memory_write", "remember", "memory_forget", "ask_question"]) {
    assert.deepEqual(replies(chatOf([asked(), said("Try posole.", [tool])])), ["Try posole."]);
  }
  assert.deepEqual(replies(chatOf([asked(), said("I'll look.", ["memory_write", "read_file"])])), []);
});

test("text beside a call that needs approval comes before its card", () => {
  const { items } = chatOf([asked(), said("This removes the old map.", ["write_file"]), ...used("write_file", "needs_approval")]);
  assert.deepEqual(items.slice(-2).map(({ kind, md }) => [kind, md]), [["text", "This removes the old map."], ["approval", undefined]]);
});

test("a turn without a separate answer ends with its last text", () => {
  for (const [status, end] of [["completed", []], ["failed", ["This turn failed. No quota."]], ["cancelled", ["Stopped"]]]) {
    const chat = chatOf([asked(), ...steps(2), ended(status)]);
    assert.deepEqual(chat.items.filter(({ kind }) => kind === "text" || kind === "note").slice(1).map(({ md, label }) => md ?? label), ["Note 2. I'll check the next map.", ...end]);
  }
});

test("two turns at once keep their own notes", () => {
  const both = [asked("a"), asked("b"), said("Note a.", ["read_file"], "a"), said("Note b.", ["read_file"], "b"), said("Answer b.", [], "b"), ended("completed", "b"), ended("completed", "a")];
  assert.deepEqual(replies(chatOf(both)), ["Answer b.", "Note a."]);
});

test("search opens the question of a hidden note, and the note itself once it shows", () => {
  const events = [asked(), said("Note.", ["read_file"]), ...used("read_file"), said("Answer."), ended()];
  assert.equal(chatOf(events).searchTargets.get("t2"), "t1");
  const alone = chatOf([asked(), said("Note.", ["read_file"]), ended()]);
  assert.equal(alone.searchTargets.get("t2"), "t2");
});

test("live text shows once it is longer than a note", () => {
  const live = (text) => addEvents(emptyChat, [...numbered([asked()]), { seq: 1, at, kind: "assistant_draft", turnId: "turn", text }]);
  assert.deepEqual(replies(live("I'll look for the original maps.")), []);
  assert.deepEqual(replies(live("They landed. ".repeat(20))), ["They landed. ".repeat(20)]);
});

test("screen readers are told the answer and not the notes", () => {
  const events = numbered([asked(), ...steps(8), said("They landed at Kujukuri."), ended()]);
  let chat = addEvents(emptyChat, events.slice(0, 1));
  const heard = events.slice(1).flatMap((event) => {
    const next = addEvents(chat, [event]);
    const news = newAnnouncements(chat.items, next.items);
    chat = next;
    return news;
  });
  assert.deepEqual(heard, ["They landed at Kujukuri."]);
});

test("an answer beside a question card shows at once, whatever else the message calls", () => {
  assert.deepEqual(replies(chatOf([asked(), said("Here is the plan.", ["ask_question", "read_file"])])), ["Here is the plan."]);
});

test("an older note does not come up beside an approval that has no text", () => {
  const events = [asked(), ...steps(1), said("", ["write_file"]), ...used("write_file", "needs_approval")];
  assert.deepEqual(replies(chatOf(events)), []);
  assert.deepEqual(replies(chatOf([...events, ended()])), ["Note 1. I'll check the next map."]);
});

test("search opens a real row for a note in a turn that a worker started", () => {
  const chat = chatOf([{ ...asked(), from: { kind: "subagent", title: "Maps", status: "completed" } }, said("Note.", ["read_file"]), said("Answer."), ended()]);
  assert.ok(chat.items.some(({ id }) => id === chat.searchTargets.get("t2")));
});
