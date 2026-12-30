import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { answersIn, isAnswered, pickOf, withCustom, withOption } = await load("/src/components/question-card/draft.ts");
const { exportConversation } = await load("/src/core/export.ts");
const { parseWorld } = await load("/src/core/saved.ts");
const { createNative, roster } = await load("/src/native/core.ts");

const questions = [
  { id: "when", prompt: "When?", options: [{ id: "now", label: "Now", style: "primary" }, { id: "later", label: "Later" }] },
  { id: "parts", prompt: "Which parts?", select: "multiple", allowCustom: true, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
];
const answers = [{ questionId: "when", optionIds: ["later"] }, { questionId: "parts", optionIds: ["a"], custom: "C" }];
const event = (seq, kind, more) => ({ seq, at: "2026-12-01T09:00:00.000Z", kind, ...more });
const started = (seq, more) => event(seq, "turn_started", { turnId: `turn-${seq}`, text: "Hi", ...more });
const asks = (access = "safe", input = { questions }) => event(2, "tool_call", { callId: "call-1", tool: "ask_question", input, access });
const result = (seq, status = "ok") => event(seq, "tool_result", { callId: "call-1", status, output: "" });
const ended = (seq, status = "completed") => event(seq, "turn_ended", { status, reason: "" });
const asked = [started(1), asks(), event(3, "tool_started", { callId: "call-1" }), result(4), ended(5)];
const kinds = ({ items }) => items.filter(({ kind }) => kind !== "time").map(({ kind, state }) => (state ? `${kind} ${state}` : kind));

test("a question takes the place of its tool call and waits", () => {
  const chat = addEvents(emptyChat, asked);
  assert.deepEqual(kinds(chat), ["text", "question open"]);
  assert.deepEqual(chat.items.at(-1).card, { callId: "call-1", questions, settlement: null });
  assert.equal(chat.status, null);
});

test("the answer locks the card instead of showing as a message, and a dismissal skips it", () => {
  const answered = addEvents(emptyChat, [...asked, started(6, { card: { callId: "call-1", state: "answered", answers } })]);
  assert.deepEqual(kinds(answered), ["text", "question answered"]);
  assert.deepEqual(answered.items.at(-1).card.settlement, { state: "answered", answers });
  const dismissed = addEvents(emptyChat, [...asked, started(6, { card: { callId: "call-1", state: "dismissed" } })]);
  assert.deepEqual(kinds(dismissed), ["text", "question skipped"]);
});

test("a call that did not show a card leaves none", () => {
  assert.deepEqual(kinds(addEvents(emptyChat, [started(1), asks(), result(3, "cancelled"), ended(4, "cancelled")])), ["text", "note"]);
  assert.deepEqual(kinds(addEvents(emptyChat, [started(1), asks("rejected"), result(3, "error")])), ["text", "tool done"]);
  assert.deepEqual(kinds(addEvents(emptyChat, [started(1), asks("safe", { questions: "?" }), result(3)])), ["text", "tool done"]);
});

test("a rule that asks first shows the approval and then the card", () => {
  const chat = addEvents(emptyChat, [started(1), asks("needs_approval"), event(3, "approval_decided", { callId: "call-1", decision: "approve" }), result(4), ended(5)]);
  assert.deepEqual(kinds(chat), ["text", "approval allowed", "question open"]);
});

test("a single choice replaces the last one, and custom text replaces the option", () => {
  const [when, parts] = questions;
  const custom = { ...when, allowCustom: true };
  const new_ = { step: 0, picks: new Map() };
  const later = withOption(withOption(new_, custom, "now"), custom, "later");
  assert.deepEqual(pickOf(later, custom), { optionIds: ["later"] });
  const typed = withCustom(later, custom, "Tomorrow");
  assert.deepEqual(answersIn(typed, [custom]), [{ questionId: "when", optionIds: [], custom: "Tomorrow" }]);
  assert.deepEqual(pickOf(withOption(typed, custom, "now"), custom), { optionIds: ["now"] });
  const both = withCustom(withOption(withOption(withOption(new_, parts, "a"), parts, "b"), parts, "a"), parts, " C ");
  assert.deepEqual(answersIn(both, [parts]), [{ questionId: "parts", optionIds: ["b"], custom: "C" }]);
  assert.equal(isAnswered(pickOf(withCustom(new_, parts, "  "), parts)), false);
  assert.equal(isAnswered(pickOf(new_, { ...parts, id: "constructor" })), false);
});

test("an export holds one plain question for each step, which Skydocked can read again", () => {
  const { items } = addEvents(emptyChat, [...asked, started(6, { card: { callId: "call-1", state: "answered", answers } })]);
  const world = roster();
  const [bot] = world.bots;
  world.conversations = { [bot.id]: { phase: "ready", items } };
  const { items: saved } = JSON.parse(exportConversation(world, bot.id, "json").text);
  assert.deepEqual(saved.slice(-2), [
    { id: "call-1:q1", kind: "question", title: "When?", options: ["Now", "Later"], state: "answered", answer: [1] },
    { id: "call-1:q2", kind: "question", title: "Which parts?", options: ["A", "B"], state: "answered", multi: true, other: true, answer: [0], otherText: "C" },
  ]);
  const parsed = parseWorld({ ...roster(), conversations: { [bot.id]: saved } });
  assert.deepEqual(parsed.conversations[bot.id], saved);
  assert.match(exportConversation(world, bot.id, "md").text, /asked:\*\* Which parts\?/);
});

test("a question is news, and its answer goes to agentd", async () => {
  const calls = [];
  const news = [];
  let update;
  const core = createNative({
    shell: { follow: async (_, onUpdate) => void (update ??= onUpdate), settleQuestionCard: async (card) => void calls.push(card) },
    saved: { read: () => undefined, write() {} },
    onRefused() {}, onArrived() {}, onTrouble() {}, onTurnEnded() {},
    onNews: ({ kind, text }) => news.push([kind, text]),
  });
  await core.load();
  const botId = core.snapshot().bots[0].id;
  update({ kind: "opening", lastSeq: 0 });
  update({ kind: "events", events: asked });
  assert.deepEqual(news, [["reply", "When?"]]);
  assert.equal(core.snapshot().bots[0].preview, "When?");
  const settlement = { state: "answered", answers };
  await core.settleQuestionCard({ botId, callId: "call-1", settlement });
  assert.deepEqual(calls, [{ id: botId, isRun: false, callId: "call-1", settlement }]);
});

test("a failed question cannot hide the next tool start or result during replay", () => {
  const events = [
    started(1), asks(), result(3, "error"),
    event(4, "tool_call", { callId: "file", tool: "read_file", input: { path: "plan" }, access: "safe" }),
    event(5, "tool_started", { callId: "file" }),
    event(6, "tool_result", { callId: "file", status: "ok", output: "ready" }),
  ];
  const running = addEvents(emptyChat, events.slice(0, -1));
  assert.deepEqual(running.items.at(-1).steps, [{ label: "Running", active: true }]);
  const replay = addEvents(emptyChat, events);
  for (let mask = 0; mask < 2 ** (events.length - 1); mask++) {
    let chat = emptyChat;
    let start = 0;
    for (let end = 1; end <= events.length; end++) {
      if (end === events.length || (mask & (1 << (end - 1)))) {
        chat = addEvents(chat, events.slice(start, end));
        start = end;
      }
    }
    assert.deepEqual(chat, replay, `batch boundaries ${mask.toString(2)}`);
  }
  assert.deepEqual(kinds(replay), ["text", "tool done"]);
  assert.deepEqual(replay.items.at(-1).steps, [{ label: "ready", done: true }]);
});
