import assert from "node:assert/strict";
import { test } from "node:test";
import { testConnectors } from "./connectors.mjs";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { createNative, roster, withoutMessage } = await load("/src/native/core.ts");
const { hasChatCard, messageReceipt, newAnnouncements } = await load("/src/core/text.ts");
const { parseWorld } = await load("/src/core/saved.ts");
await testConnectors(load);

const at = (minute) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const started = (seq, text, minute = 0) => ({ seq, at: at(minute), kind: "turn_started", turnId: `turn-${seq}`, text });
const said = (seq, text, minute = 0) => ({ seq, at: at(minute), kind: "assistant_message", content: [{ type: "text", text }] });
const ended = (seq, status = "completed", reason = "", minute = 0) => ({ seq, at: at(minute), kind: "turn_ended", status, reason });
const asks = (seq, callId) => [
  { seq, at: at(0), kind: "tool_call", callId, tool: "write_file", input: { path: "notes.md" }, access: "needs_approval" },
  { seq: seq + 1, at: at(0), kind: "waiting_approval", callId, reason: "Changes a file" },
];

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

async function openCore({ saved, opensFirst, ...answers } = {}) {
  const calls = [];
  const follows = new Map();
  const news = [];
  let turnsEnded = 0;
  const refused = [];
  const arrived = [];
  const troubles = [];
  const written = [];
  const answer = (name) => async (input) => {
    calls.push([name, input]);
    return answers[name]?.(input);
  };
  const core = createNative({
    shell: {
      follow: async (botId, onUpdate) => void follows.set(botId, onUpdate),
      sendMessage: answer("sendMessage"),
      stopTurn: answer("stopTurn"),
      decide: answer("decide"),
      forgetBot: answer("forgetBot"),
      resetConversations: answer("resetConversations"),
    },
    saved: { read: () => saved, write: (world) => written.push(world) },
    ...(opensFirst && { opensFirst: () => opensFirst }),
    onRefused: (message, error) => refused.push([message, error]),
    onArrived: (message) => arrived.push(message),
    onTrouble: (error) => troubles.push(error),
    onNews: ({ kind, bot, text }) => news.push([kind, bot.id, text]),
    onTurnEnded: () => turnsEnded++,
  });
  await core.load();
  const bot = core.snapshot().bots[0].id;
  const other = core.snapshot().bots[1].id;
  const update = (value, id = bot) => follows.get(id)(value);
  const events = (...list) => update({ kind: "events", events: list });
  return { core, bot, other, follows, calls, news, refused, arrived, troubles, written, update, events, turnsEnded: () => turnsEnded, conversation: () => core.snapshot().conversations[bot] };
}

const firstBot = roster().bots[0].id;
const others = roster().bots.length;

test("the open chat loads before the history of any other Bot", async () => {
  const { follows, update, events, conversation } = await openCore({ opensFirst: firstBot });
  assert.deepEqual([...follows.keys()], [firstBot]);
  update({ kind: "opening", lastSeq: 2 });
  events(started(1, "Hello"));
  await settled();
  assert.equal(conversation().phase, "loading");
  assert.equal(follows.size, 1);
  events(said(2, "Hi"));
  assert.equal(conversation().phase, "ready");
  assert.equal(follows.size, 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(follows.size, 2);
  const last = roster().bots.at(-1).id;
  assert.deepEqual([...(await openCore({ opensFirst: last })).follows.keys()], [last]);
});

test("the histories load one at a time until every Bot has one, and a chat that the user opens comes next", async () => {
  const { core, follows, update } = await openCore({ opensFirst: firstBot });
  const answer = async (id) => {
    update({ kind: "opening", lastSeq: 1 }, id);
    update({ kind: "events", events: [started(1, "Hello")] }, id);
    await new Promise((resolve) => setTimeout(resolve, id === firstBot ? 100 : 5));
  };
  const [, second, third] = roster().bots.map(({ id }) => id);
  const last = roster().bots.at(-1).id;
  await answer(firstBot);
  core.open(last);
  assert.deepEqual([...follows.keys()], [firstBot, second, last]);
  await answer(last);
  assert.equal(follows.size, 3);
  await answer(second);
  assert.deepEqual([...follows.keys()], [firstBot, second, last, third]);
  for (let i = 3; i < others; i++) {
    assert.equal(follows.size, Math.min(i + 1, others));
    await answer([...follows.keys()][i]);
  }
  assert.deepEqual(new Set(follows.keys()), new Set(roster().bots.map(({ id }) => id)));
});

test("the next history does not wait for a chat that has none, loses its connection or is not open any more", async () => {
  for (const start of [
    ({ update }) => update({ kind: "opening", lastSeq: 0 }),
    ({ update }) => update({ kind: "disconnected" }),
    ({ core, other }) => core.open(other),
  ]) {
    const opened = await openCore({ opensFirst: firstBot });
    assert.equal(opened.follows.size, 1);
    start(opened);
    await settled();
    assert(opened.follows.size > 1);
  }
  assert.equal((await openCore({ opensFirst: "gone" })).follows.size, 1);
});

test("a Bot whose history never reports does not keep the others waiting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { follows, update } = await openCore({ opensFirst: firstBot });
  update({ kind: "opening", lastSeq: 0 });
  assert.equal(follows.size, 2);
  t.mock.timers.tick(3_000);
  assert.equal(follows.size, 3);
});

test("a turn that ends after the launch is news, also when its Bot has to wait for its history", async () => {
  const { other, update, news, core } = await openCore({ opensFirst: firstBot });
  update({ kind: "opening", lastSeq: 0 });
  update({ kind: "opening", lastSeq: 7 }, other);
  update({ kind: "events", events: [started(2, "Old"), said(3, "Old reply"), ended(4)] }, other);
  assert.deepEqual(news, []);
  const later = (event) => ({ ...event, at: new Date(Date.now() + 1_000).toISOString() });
  update({ kind: "events", events: [started(5, "New"), said(6, "New reply"), ended(7)].map(later) }, other);
  assert.deepEqual(news, [["reply", other, "New reply"]]);
  assert.equal(core.snapshot().bots.find(({ id }) => id === other).unread, true);
});

test("a voice call leaves one line in the chat, and its actions leave no status behind", async () => {
  const over = { seq: 9, at: at(4), kind: "call_ended", callId: "call-1", startedAt: at(0), endedAt: at(4) };
  const wrote = [
    ...asks(3, "w1"),
    { seq: 5, at: at(1), kind: "approval_decided", callId: "w1", decision: "approve" },
    { seq: 6, at: at(1), kind: "tool_started", callId: "w1" },
    { seq: 7, at: at(1), kind: "tool_result", callId: "w1", status: "ok", output: "wrote it" },
  ];
  const during = addEvents(emptyChat, wrote.map((event) => ({ ...event, task: { call: true } })));
  assert.deepEqual(during.items.map(({ kind }) => kind), ["approval", "tool"]);
  assert.equal(during.status, null);
  const after = addEvents(during, [over, { seq: 10, at: at(4), kind: "call_report", callId: "call-1", text: "" }]);
  assert.deepEqual(after.items.at(-1), { id: "call9", kind: "event", icon: "voice", lead: "Call", detail: "4 min", callId: "call-1" });
  assert.equal(after.items.length, 3);
});

test("work from a call shows on the line of the call until its result arrives, and can be stopped there", async () => {
  const over = { seq: 9, at: at(4), kind: "call_ended", callId: "call-1", startedAt: at(0), endedAt: at(4) };
  const task = { seq: 10, at: at(4), kind: "call_task", callId: "call-1", turnId: "spoken" };
  const result = (more) => ({ seq: 20, at: at(9), kind: "call_result", callId: "call-1", turnId: "spoken", status: "completed", reason: "", text: "# Lighthouses", ...more });
  const line = ({ items }) => items.find(({ id }) => id === "call9");
  const card = addEvents(emptyChat, asks(3, "w1").map((event) => ({ ...event, turnId: "spoken", task: { call: true } })));
  const waiting = addEvents(card, [over, task]);
  assert.equal(waiting.status.label, "Waiting for your approval");
  const working = addEvents(emptyChat, [over, task]);
  assert.deepEqual([line(working).working, working.status.label, working.turnId], [true, "Working on your call", "spoken"]);
  const done = addEvents(working, [result()]);
  assert.deepEqual([line(done).working, done.status, done.turnId], [false, null, null]);
  assert.deepEqual(done.items.at(-1), { id: "t20", kind: "text", from: "bot", md: "# Lighthouses" });
  assert.equal(addEvents(working, [result({ text: "" })]).items.length, 1);
  assert.equal(addEvents(working, [result({ status: "cancelled", text: "" })]).items.at(-1).label, "Stopped");
  assert.match(addEvents(working, [result({ status: "failed", reason: "no model", text: "" })]).items.at(-1).label, /no model/);

  const { core, bot, calls, news, events, update, turnsEnded } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  events(over, task, { ...task, seq: 11, turnId: "aside" });
  core.stopForMessage(bot, "call9")();
  assert.deepEqual(calls.filter(([name]) => name === "stopTurn").map(([, body]) => body), [{ botId: bot, turnId: "spoken" }, { botId: bot, turnId: "aside" }]);
  events(result());
  assert.deepEqual(news.at(-1), ["reply", bot, "Lighthouses"]);
  assert.equal(turnsEnded(), 1);
});

test("a finished turn becomes a question and an answer", () => {
  const chat = addEvents(emptyChat, [started(2, "Hello"), said(3, "Hi there"), ended(4)]);
  assert.deepEqual(chat.items.map(({ kind, from, md }) => [kind, from, md]), [
    ["time", undefined, undefined], ["text", "user", "Hello"], ["text", "bot", "Hi there"],
  ]);
  assert.equal(chat.turnId, null);
  assert.equal(chat.status, null);
});

test("replaying or reordering a transcript does not announce old replies again", () => {
  const events = [started(2, "Hello"), said(3, "**Hi**"), ended(4)];
  const chat = addEvents(emptyChat, events);
  const replay = addEvents(emptyChat, events);
  assert.deepEqual(newAnnouncements(chat.items, chat.items.slice()), []);
  assert.deepEqual(newAnnouncements(chat.items, replay.items.toReversed()), []);
  const reply = chat.items.at(-1);
  assert.deepEqual(newAnnouncements(chat.items, [{ ...reply, md: "Hi" }]), []);
  assert.deepEqual(newAnnouncements(chat.items, [{ ...reply, md: "Edited" }]), ["Edited"]);
  const next = addEvents(chat, [started(5, "Again"), said(6, "**Hi**"), ended(7)]);
  assert.deepEqual(newAnnouncements(chat.items, next.items), ["Hi"]);
});

test("a new time heading needs a pause of more than 30 minutes", () => {
  const times = (minute) =>
    addEvents(emptyChat, [started(2, "One"), ended(3), started(4, "Two", minute)]).items.filter(({ kind }) => kind === "time").length;
  assert.equal(times(30), 1);
  assert.equal(times(31), 2);
});

test("an approval waits, and then shows the run and its result", () => {
  const waiting = addEvents(emptyChat, [started(2, "Save it"), ...asks(3, "call-1")]);
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.status.label, "Waiting for your approval");
  const done = addEvents(waiting, [
    { seq: 5, at: at(0), kind: "approval_decided", callId: "call-1", decision: "approve" },
    { seq: 6, at: at(0), kind: "tool_started", callId: "call-1" },
    { seq: 7, at: at(0), kind: "tool_result", callId: "call-1", status: "ok", output: "Saved" },
  ]);
  assert.equal(done.waiting, false);
  assert.deepEqual(done.items.slice(2).map(({ kind, state }) => [kind, state]), [["approval", "allowed"], ["tool", "done"]]);
  assert.equal(done.items.at(-1).steps[0].label, "Saved");
});

test("a rule can allow a tool without putting its name in chat or announcing it", () => {
  const [call, wait] = asks(2, "c");
  const allow = { seq: 4, at: at(0), kind: "approval_decided", callId: "c", decision: "approve" };
  const automatic = addEvents(emptyChat, [call, allow]);
  assert.equal(hasChatCard(automatic.items[0]), false);
  assert.deepEqual(newAnnouncements([], automatic.items), []);
  const manual = addEvents(emptyChat, [call, wait, allow]);
  assert.equal(hasChatCard(manual.items[0]), true);
  assert.deepEqual(newAnnouncements([], manual.items), ["Allowed · Write notes.md"]);
});

test("only successful sends leave a teammate receipt, including after approval and replay", () => {
  for (const priority of [true, false]) {
    const call = { seq: 1, at: at(0), kind: "tool_call", callId: "c", tool: "send_to_agent", input: { to: "Fern", priority }, access: "needs_approval" };
    const events = [
      call, { seq: 2, at: at(0), kind: "waiting_approval", callId: "c", reason: "Sends a message" },
      { seq: 3, at: at(0), kind: "approval_decided", callId: "c", decision: "approve" },
      { seq: 4, at: at(0), kind: "tool_started", callId: "c" },
    ];
    const running = addEvents(emptyChat, events);
    assert.equal(running.status.label, "Working");
    assert.equal(messageReceipt(running.items.at(-1)), "");
    for (const status of ["ok", "denied", "error", "cancelled", "interrupted"]) {
      const result = { seq: 5, at: at(0), kind: "tool_result", callId: "c", status, output: "Sent. Internal details" };
      const done = addEvents(running, [result]);
      const receipt = priority ? "Sent a message to Fern" : "Queued a message for Fern";
      assert.deepEqual(newAnnouncements(running.items, done.items), status === "ok" ? [receipt] : []);
      assert.deepEqual(done, addEvents(emptyChat, [...events, result]));
    }
  }
});

test("a call that writes a Page leaves a card, with or without an approval", () => {
  const receipt = JSON.stringify({ id: "page_1", title: "Plan", version: 2 });
  const cards = (tool, { access = "safe", status = "ok", output = receipt } = {}) => addEvents(emptyChat, [
    { seq: 1, at: at(0), kind: "tool_call", callId: "c", tool, input: { title: "Plan" }, access },
    { seq: 2, at: at(0), kind: "tool_started", callId: "c" },
    { seq: 3, at: at(0), kind: "tool_result", callId: "c", status, output },
  ]).items.flatMap(({ pageCall }) => (pageCall?.page ? [pageCall] : []));
  const page = { id: "page_1", title: "Plan", version: 2 };
  assert.deepEqual(cards("write_page"), [{ change: "created", page }]);
  assert.deepEqual(cards("edit_page", { access: "needs_approval" }), [{ change: "updated", page }]);
  for (const other of ["read_page", "run_command", "mcp__x__write_page"]) assert.deepEqual(cards(other), []);
  assert.deepEqual(cards("write_page", { status: "error" }), []);
  for (const output of ["", "null", "[]", '{"id":1}']) assert.deepEqual(cards("write_page", { output }), []);
});

test("a failed turn says why, and a cancelled turn says that it stopped", () => {
  const note = (status, reason) => addEvents(emptyChat, [started(2, "Go"), ended(3, status, reason)]).items.at(-1).label;
  assert.equal(note("failed", "No API key."), "This turn failed. No API key.");
  assert.equal(note("cancelled", "stopped"), "Stopped");
});

test("events give the same items in one batch or one by one", () => {
  const all = [started(2, "Save it"), ...asks(3, "call-1"), ended(5, "cancelled")];
  assert.deepEqual(all.reduce((chat, event) => addEvents(chat, [event]), emptyChat), addEvents(emptyChat, all));
});

test("tool replay matches the latest approval and tool independently across every reconnect boundary", () => {
  const call = (seq, callId, path) => ({
    seq, at: at(0), kind: "tool_call", callId, tool: "read_file", input: { path }, access: "safe",
  });
  const begin = (seq, callId) => ({ seq, at: at(0), kind: "tool_started", callId });
  const result = (seq, callId, output) => ({ seq, at: at(0), kind: "tool_result", callId, status: "ok", output });
  const events = [
    started(1, "Review"),
    begin(2, "missing"), result(3, "x", "early"),
    call(4, "x", "old"), ...asks(5, "x"), ...asks(7, "x"),
    call(9, "x", "new"), call(10, "x:run", "literal"),
    begin(11, "x"), result(12, "x", "first"),
    call(13, "x:run", "later"), result(14, "x", "second"),
  ];
  const expected = events.reduce((chat, event) => addEvents(chat, [event]), emptyChat);
  assert.deepEqual(expected.items.slice(2).map((item) => [item.title, item.state, item.steps?.[0]?.label]), [
    ["Read old", "running", "Waiting"],
    ["Write notes.md", "open", undefined],
    ["Write notes.md", "denied", undefined],
    ["Read new", "done", "second"],
    ["Read literal", "running", "Waiting"],
    ["Write notes.md", "done", "first"],
    ["Read later", "done", "second"],
  ]);
  for (let split = 0; split <= events.length; split++) {
    const snapshot = addEvents(emptyChat, events.slice(0, split));
    const original = structuredClone(snapshot);
    assert.deepEqual(addEvents(snapshot, events.slice(split)), expected);
    assert.deepEqual(snapshot, original);
  }
});

test("the first start has Bots and no invented conversations", async () => {
  const { bots, conversations, apps } = roster();
  assert.ok(bots.length > 1);
  assert.deepEqual(conversations, {});
  assert.ok(bots.every(({ tasks, routines, preview }) => !tasks.length && !routines.length && !preview));
  assert.ok(apps.every(({ on }) => !on));
});

test("a conversation loads until its whole history is here, without news", async () => {
  const { update, events, conversation, news } = await openCore();
  assert.equal(conversation().phase, "loading");
  update({ kind: "opening", lastSeq: 4 });
  events(started(2, "Hello"), said(3, "Hi"));
  assert.equal(conversation().phase, "loading");
  events(ended(4));
  assert.equal(conversation().phase, "ready");
  assert.equal(conversation().items.at(-1).md, "Hi");
  assert.deepEqual(news, []);
});

test("a Bot without a session opens empty", async () => {
  const { update, conversation } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  assert.deepEqual(conversation(), { phase: "ready", items: [] });
});

test("the reason for being offline shows in an empty chat until agentd answers", async () => {
  const { core, update, events, conversation } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  core.setAgentd({ state: "unavailable", reason: "agentd was not found." });
  update({ kind: "opening", lastSeq: 0 });
  assert.match(conversation().items[0].label, /agentd was not found/);
  core.setAgentd({ state: "connected", url: "http://127.0.0.1:7717" });
  assert.deepEqual(conversation(), { phase: "ready", items: [] });
  events(started(2, "Hello"), said(3, "Hi"), ended(4));
  core.setAgentd({ state: "unavailable", reason: "agentd stopped." });
  assert.equal(conversation().items.at(-1).md, "Hi");
});

test("the offline note gives way to loading, and never turns into the history", async () => {
  const { core, update, events, conversation } = await openCore();
  core.setAgentd({ state: "unavailable", reason: "agentd was not found." });
  assert.match(conversation().items[0].label, /agentd was not found/);
  const phases = [];
  core.subscribe(() => phases.push(conversation().phase));
  core.setAgentd({ state: "connected", url: "http://127.0.0.1:7717" });
  update({ kind: "opening", lastSeq: 3 });
  events(started(2, "Hello"), said(3, "Hi"));
  assert.equal(phases[0], "loading");
  assert.equal(phases.at(-1), "ready");
});

test("the end of a turn is told however it ends, once for each update", async () => {
  const { events, turnsEnded } = await openCore();
  events(started(1, "Write a plan"), said(2, "Working on it"));
  assert.equal(turnsEnded(), 0);
  events(ended(3, "cancelled"), started(4, "Write it again"));
  assert.equal(turnsEnded(), 1);
  events(ended(5, "failed"), started(6, "Once more"), ended(7));
  assert.equal(turnsEnded(), 2);
});

test("history reports the first finished turn and catches up once, even when the last batch starts a turn", async () => {
  const { update, events, turnsEnded, other } = await openCore();
  update({ kind: "opening", lastSeq: 9 });
  events(started(1, "One"), ended(2));
  assert.equal(turnsEnded(), 1);
  events(started(3, "Two"), ended(4, "failed"));
  events(started(5, "Three"), ended(6, "cancelled"));
  assert.equal(turnsEnded(), 1);

  update({ kind: "opening", lastSeq: 0 }, other);
  update({ kind: "events", events: [started(1, "Live"), ended(2)] }, other);
  assert.equal(turnsEnded(), 2);
  events(started(9, "Still working"));
  assert.equal(turnsEnded(), 3);
  events(ended(10));
  assert.equal(turnsEnded(), 4);
});

test("clearing history flushes pending turns once and a new history starts clean", async () => {
  const { update, events, turnsEnded } = await openCore();
  update({ kind: "opening", lastSeq: 8 });
  events(started(1, "One"), ended(2));
  events(started(3, "Two"), ended(4));
  assert.equal(turnsEnded(), 1);
  update({ kind: "cleared" });
  assert.equal(turnsEnded(), 2);
  update({ kind: "opening", lastSeq: 1 });
  events(started(1, "New"));
  assert.equal(turnsEnded(), 2);
  events(ended(2));
  assert.equal(turnsEnded(), 3);
});

test("a replay ending in a batch with live turns reports that batch once", async () => {
  const { update, events, turnsEnded } = await openCore();
  update({ kind: "opening", lastSeq: 6 });
  events(started(1, "One"), ended(2));
  events(started(3, "Two"), ended(4));
  events(started(5, "Three"), ended(6), started(7, "Live"), ended(8));
  assert.equal(turnsEnded(), 2);
});

test("live events are news, and mark a Bot that is not on screen as unread", async () => {
  const { core, bot, other, update, events, news } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  core.open(other);
  events(started(2, "Hello"), said(3, "Hi"), ended(4));
  events(started(5, "Save"), ...asks(6, "call-1"));
  events(ended(8, "failed", "No API key."));
  assert.deepEqual(news.map(([kind, id]) => [kind, id]), [["reply", bot], ["approval", bot], ["failure", bot]]);
  assert.equal(core.snapshot().bots[0].unread, true);
  assert.equal(core.isWaiting(bot), false);
});

test("a second try of a refused message keeps its turn id, and a delivered one does not", async () => {
  let up = false;
  const { core, bot, calls, refused } = await openCore({
    sendMessage() {
      if (!up) throw { kind: "unreachable", message: "agentd does not answer" };
    },
  });
  const send = async () => {
    core.send({ botId: bot, text: "Hello" });
    await settled();
    return calls.at(-1)[1].turnId;
  };
  const first = await send();
  assert.deepEqual(refused[0][0], { botId: bot, text: "Hello" });
  up = true;
  assert.equal(await send(), first);
  assert.notEqual(await send(), first);
});

test("a decision that fails can be made again", async () => {
  const { core, bot, update, events, conversation, troubles, calls } = await openCore({
    decide() {
      throw { kind: "unreachable", message: "agentd does not answer" };
    },
  });
  update({ kind: "opening", lastSeq: 0 });
  events(started(2, "Save"), ...asks(3, "call-1"));
  const state = () => conversation().items.find(({ id }) => id === "call-1").state;
  core.resolveApproval({ botId: bot, itemId: "call-1", allow: true });
  assert.equal(state(), "processing");
  await settled();
  assert.equal(state(), "open");
  assert.equal(troubles.length, 1);
  assert.deepEqual(calls, [["decide", { botId: bot, callId: "call-1", allow: true }]]);
});

test("the app saves reactions, and leaves messages to agentd", async () => {
  const { core, bot, update, events, written } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  events(started(2, "Hello"), said(3, "Hi"), ended(4));
  core.react({ botId: bot, itemId: "t3", emoji: "🎉" });
  await settled();
  const kept = written.at(-1).conversations;
  assert.deepEqual(Object.keys(kept), [bot]);
  assert.deepEqual(kept[bot].map(({ id, reaction }) => [id, reaction]), [["t3", "🎉"]]);

  const reopened = await openCore({ saved: written.at(-1) });
  reopened.update({ kind: "opening", lastSeq: 4 });
  reopened.events(started(2, "Hello"), said(3, "Hi"), ended(4));
  assert.equal(reopened.conversation().items.at(-1).reaction, "🎉");
});

test("starting over leaves one empty Chief of Staff", async () => {
  const { core, bot, update, events } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  events(started(2, "Hello"), said(3, "Hi"), ended(4));
  core.reset();
  await settled();
  const { bots, conversations } = core.snapshot();
  assert.deepEqual(bots.map(({ name }) => name), ["Chief of Staff"]);
  update({ kind: "opening", lastSeq: 0 }, bots[0].id);
  assert.deepEqual(core.snapshot().conversations[bots[0].id], { phase: "ready", items: [] });
  assert.equal(conversations[bot], undefined);
});

test("a saved world opens with every Bot it had", async () => {
  const { bots: known, apps } = roster();
  const bots = known.slice(2, 5).map((bot) => ({ ...bot, name: `Old ${bot.name}` }));
  const saved = { bots, conversations: {}, library: {}, apps };
  const { core } = await openCore({ saved });
  assert.deepEqual(core.snapshot().bots.map(({ id, name }) => [id, name]), bots.map(({ id, name }) => [id, name]));
});

test("a message whose turn began is not given back, and the same words can be sent again", async () => {
  let lose;
  const lost = new Promise((_, reject) => { lose = reject; });
  const { core, bot, calls, refused, update, events } = await openCore({ sendMessage: () => lost });
  update({ kind: "opening", lastSeq: 0 });
  const send = () => {
    core.send({ botId: bot, text: "Go on" });
    return calls.at(-1)[1].turnId;
  };
  const turnId = send();
  events({ ...started(2, "Go on"), turnId }, ended(3));
  lose(new Error("no answer"));
  await settled();
  assert.deepEqual(refused, []);
  assert.notEqual(send(), turnId);
});

test("a refused message whose turn began after all leaves the composer, so it cannot run twice", async () => {
  const answers = [Promise.reject(new Error("no answer")), undefined];
  const { core, bot, calls, refused, arrived, update, events } = await openCore({ sendMessage: () => answers.shift() });
  update({ kind: "opening", lastSeq: 0 });
  const send = async () => {
    core.send({ botId: bot, text: "Yes" });
    await settled();
    return calls.at(-1)[1].turnId;
  };
  const first = await send();
  assert.equal(refused.length, 1);
  events({ ...started(2, "Yes"), turnId: first }, ended(3));
  assert.deepEqual(arrived, [{ botId: bot, text: "Yes" }]);
  assert.notEqual(await send(), first);
});

test("a message whose turn began is not given back after another one was sent", async () => {
  let lose;
  const lost = new Promise((_, reject) => { lose = reject; });
  const answers = [lost, undefined];
  const { core, bot, calls, refused, update, events } = await openCore({ sendMessage: () => answers.shift() });
  update({ kind: "opening", lastSeq: 0 });
  core.send({ botId: bot, text: "One" });
  core.send({ botId: bot, text: "Two" });
  events({ ...started(2, "One"), turnId: calls[0][1].turnId }, ended(3));
  lose(new Error("no answer"));
  await settled();
  assert.deepEqual(refused, []);
});

test("two refused messages keep their own turn ids", async () => {
  const { core, bot, calls, refused, arrived, update, events } = await openCore({ sendMessage: () => Promise.reject(new Error("no answer")) });
  update({ kind: "opening", lastSeq: 0 });
  const send = async (text) => {
    core.send({ botId: bot, text });
    await settled();
    return calls.at(-1)[1].turnId;
  };
  const first = await send("First");
  const second = await send("Second");
  assert.equal(refused.length, 2);
  events({ ...started(2, "First"), turnId: first }, ended(3));
  assert.deepEqual(arrived, [{ botId: bot, text: "First" }]);
  assert.equal(await send("Second"), second);
});

test("a message that began leaves the draft, and other words stay", () => {
  assert.equal(withoutMessage("Yes ", "Yes"), "");
  assert.equal(withoutMessage("Yes\nand then ", "Yes"), "and then ");
  assert.equal(withoutMessage("Second\nYes", "Yes"), "Second");
  assert.equal(withoutMessage("Yes please", "Yes"), "Yes please");
});

test("a refused reply comes back with the message it replies to", async () => {
  const { core, bot, refused, update, events } = await openCore({ sendMessage: () => Promise.reject(new Error("busy")) });
  update({ kind: "opening", lastSeq: 0 });
  events(started(2, "Hello"), said(3, "Hi"), ended(4));
  core.send({ botId: bot, text: "Why?", replyTo: "t3" });
  await settled();
  assert.deepEqual(refused[0][0], { botId: bot, text: "Why?", replyTo: "t3" });
});

test("the chosen model goes with the message, and a message without one sends none", async () => {
  const { core, bot, calls, update } = await openCore();
  update({ kind: "opening", lastSeq: 0 });
  const selection = { provider: "claude-cli", model: "opus", effort: "high" };
  core.send({ botId: bot, text: "One", selection });
  core.send({ botId: bot, text: "Two" });
  assert.deepEqual(calls[0][1].selection, selection);
  assert.equal("selection" in calls[1][1], false);
});

test("each Bot sends its name, its own instructions and model, and a model from the chat bar comes first", async () => {
  const { core, bot, other, calls } = await openCore();
  const sonnet = { provider: "claude-cli", model: "sonnet" };
  core.updateBot({ botId: bot, patch: { instructions: "Answer like a ship pilot.", selection: sonnet } });
  core.updateBot({ botId: other, patch: { instructions: "Answer in rhyme." } });
  core.send({ botId: bot, text: "One" });
  core.send({ botId: other, text: "Two" });
  const chosen = { provider: "codex-cli", model: "gpt-5", effort: "high" };
  core.send({ botId: bot, text: "Three", selection: chosen });
  const sent = calls.map(([, message]) => [message.botId, message.instructions, message.selection]);
  assert.deepEqual(sent, [
    [bot, 'The user calls you "Pip".\n\nAnswer like a ship pilot.', sonnet],
    [other, 'The user calls you "Marlow".\n\nAnswer in rhyme.', undefined],
    [bot, 'The user calls you "Pip".\n\nAnswer like a ship pilot.', chosen],
  ]);
});

test("a Bot without instructions or a model sends its current name and no model", async () => {
  const { core, bot, calls } = await openCore();
  core.updateBot({ botId: bot, patch: { name: 'Pip "the pilot"' } });
  core.send({ botId: bot, text: "Hello" });
  assert.equal(calls[0][1].instructions, 'The user calls you "Pip \\"the pilot\\"".');
  assert.equal("selection" in calls[0][1], false);
});

test("instructions that leave no room for the name are sent whole, because agentd refuses longer ones", async () => {
  const { core, bot, calls } = await openCore();
  const instructions = "a".repeat(4000);
  core.updateBot({ botId: bot, patch: { instructions } });
  core.send({ botId: bot, text: "Hello" });
  assert.equal(calls[0][1].instructions, instructions);
});

test("a Bot keeps its instructions, model and avatar after a restart", async () => {
  const { core, bot, other, written } = await openCore();
  const photo = "data:image/jpeg;base64,/9j/AA==";
  const sonnet = { provider: "claude-cli", model: "sonnet", effort: "low" };
  core.updateBot({ botId: bot, patch: { photo, instructions: "Answer like a ship pilot.", selection: sonnet, shape: "drift", color: "green" } });
  core.updateBot({ botId: other, patch: { instructions: "Answer in rhyme.", shape: "petal", color: "purple" } });
  await settled();
  const saved = parseWorld(JSON.parse(JSON.stringify(written.at(-1))));

  const reopened = await openCore({ saved });
  assert.equal(reopened.core.snapshot().bots.find((each) => each.id === bot).photo, photo);
  const persona = (id) => {
    const { instructions, selection, shape, color } = reopened.core.snapshot().bots.find((each) => each.id === id);
    return { instructions, selection, shape, color };
  };
  assert.deepEqual(persona(bot), { instructions: "Answer like a ship pilot.", selection: sonnet, shape: "drift", color: "green" });
  assert.deepEqual(persona(other), { instructions: "Answer in rhyme.", selection: undefined, shape: "petal", color: "purple" });
  reopened.core.send({ botId: bot, text: "Hello" });
  assert.deepEqual(reopened.calls.at(-1)[1].selection, sonnet);
});

test("creating a Bot keeps the edited template without accepting its ID or permissions", async () => {
  const { core, written } = await openCore();
  const count = core.snapshot().bots.length;
  const botId = core.createBot({
    id: "editor", name: "Ada", shape: "clover", color: "green", instructions: "Check my dates.",
    apps: { github: true }, selection: { provider: "other", model: "test" },
  });
  assert.notEqual(botId, "editor");
  assert.equal(core.snapshot().bots.length, count + 1);
  await settled();
  const saved = parseWorld(JSON.parse(JSON.stringify(written.at(-1))));
  const reopened = await openCore({ saved });
  const bot = reopened.core.snapshot().bots.find(({ id }) => id === botId);
  assert.deepEqual([bot.name, bot.shape, bot.color, bot.instructions], ["Ada", "clover", "green", "Check my dates."]);
  assert.equal(bot.apps, undefined);
  assert.equal(bot.selection, undefined);
  reopened.core.send({ botId, text: "Review this." });
  assert.equal(reopened.calls.at(-1)[1].instructions, 'The user calls you "Ada".\n\nCheck my dates.');
});

test("a Bot keeps a model that runs with an API key after a restart", async () => {
  const { core, bot, written } = await openCore();
  const selection = { provider: "openrouter", model: "z-ai/glm-5:free" };
  core.updateBot({ botId: bot, patch: { selection } });
  await settled();
  const saved = parseWorld(JSON.parse(JSON.stringify(written.at(-1))));
  assert.deepEqual(saved.bots.find(({ id }) => id === bot).selection, selection);
});

test("tool activity distinguishes edits and full writes", () => {
  for (const [tool, input, title] of [
    ["write_file", { path: "a.md", find: "old", replace: "new" }, "Edit a.md"],
    ["write_file", { path: "a.md", content: "new" }, "Write a.md"],
  ]) {
    const chat = addEvents(emptyChat, [started(1, "hi"), { seq: 2, at: at(0), kind: "tool_call", callId: "a", tool, input, access: "safe" }]);
    assert.equal(chat.items.at(-1).title, title);
  }
});

test("a call to the browser names the page, or the control and its site", () => {
  const card = (tool, input) => addEvents(emptyChat, [started(1, "hi"), { seq: 2, at: at(0), kind: "tool_call", callId: "a", tool, input, access: "needs_approval" }]);
  const control = { site: "shop.example", element: 7, label: "Pay now" };
  for (const [tool, input, title] of [
    ["browser_open", { url: "https://shop.example/cart" }, "Open https://shop.example/cart"],
    ["browser_read", {}, "Read the open web page"],
    ["browser_click", control, "Click “Pay now” on shop.example"],
    ["browser_type", { ...control, text: "x" }, "Type in “Pay now” on shop.example"],
    ["browser_sign_in", { site: "shop.example" }, "Sign in to shop.example with your saved login"],
    ["browser_screenshot", {}, "Take a picture of the open web page"],
  ]) assert.match(JSON.stringify(card(tool, input)), new RegExp(`"title":${JSON.stringify(title)}`));
});

test("routine public search is quiet in chat and keeps its reason with the tool result", () => {
  const callId = "public-search";
  const chat = addEvents(emptyChat, [
    started(2, "Find public information"),
    { seq: 3, at: at(0), kind: "tool_call", callId, tool: "web_search", input: { query: "public records" }, access: "safe" },
    { seq: 4, at: at(0), kind: "tool_started", callId },
    { seq: 5, at: at(0), kind: "tool_result", callId, status: "ok", output: "Public result" },
    ended(6),
  ]);
  assert.equal(chat.items.some(({ kind }) => kind === "approval"), false);
  const search = chat.items.find(({ kind }) => kind === "tool");
  assert.equal(hasChatCard(search), false);
  assert.equal(search.policyReason, "Allowed as a public web search");
  assert.equal(search.steps[0].label, "Public result");
});

test("a daemon-approved action with a policy reason becomes a tool without an approval receipt", () => {
  const callId = "auto-approved";
  const call = {
    ...asks(3, callId)[0],
    policyReason: "Allowed by the tool rule",
  };
  const chat = addEvents(emptyChat, [started(2, "Save notes"), call]);
  assert.equal(chat.waiting, false);
  assert.equal(chat.items.some(({ kind }) => kind === "approval"), false);

  const done = addEvents(chat, [
    { seq: 4, at: at(0), kind: "approval_decided", callId, decision: "approve" },
    { seq: 5, at: at(0), kind: "tool_started", callId },
    { seq: 6, at: at(0), kind: "tool_result", callId, status: "ok", output: "Saved" },
  ]);
  const actions = done.items.filter(({ kind }) => kind === "tool" || kind === "approval");
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, "tool");
  assert.equal(actions[0].state, "done");
  assert.equal(actions[0].policyReason, "Allowed by the tool rule");
  assert.equal(hasChatCard(actions[0]), false);
});

test("interleaved answers omit automatic quotes and queued requests keep their original message", () => {
  const first = addEvents(emptyChat, [started(1, "Find PDFs"), started(2, "Start T3")]);
  assert.equal(first.active.length, 2);
  assert.equal(first.status.label, "Starting a thread…");
  const next = addEvents(first, [
    { ...said(3, "Ready"), turnId: "turn-2" }, { ...ended(4), turnId: "turn-2" },
    { ...started(5, "Export those PDFs"), kind: "chat_pending" },
  ]);
  assert.deepEqual(next.active.map(r => r.turnId), ["turn-1", "turn-5"]);
  assert.equal(next.items.find(item => item.md === "Ready").replyTo, undefined);
  assert.equal(next.status.label, "Grabbing PDFs…");
  const queued = addEvents(next, [
    { ...said(6, "notes.pdf"), turnId: "turn-1" }, { ...ended(7), turnId: "turn-1" },
    { ...started(8, "Export those PDFs"), turnId: "turn-5" },
  ]);
  assert.equal(queued.active[0].messageId, "t5");
  assert.equal(queued.status.label, "Packing up PDFs…");
  const last = addEvents(queued, [{ ...ended(9), turnId: "turn-5" }]);
  assert.equal(last.items.filter(item => item.md === "Export those PDFs").length, 1);
  assert.equal(last.items.find(item => item.md === "notes.pdf").replyTo, undefined);
  assert.equal(last.status, null);
});

test("a stale Stop menu cannot cancel a different request", async () => {
  const { core, bot, calls, events } = await openCore();
  events(started(1, "Find PDFs"), started(2, "Weather"));
  const stop = core.stopForMessage(bot, "t1");
  events({ ...ended(3), turnId: "turn-1" });
  stop();
  assert.equal(core.stopForMessage(bot, "t1"), undefined);
  core.stopForMessage(bot, "t2")();
  assert.deepEqual(calls, [["stopTurn", { botId: bot, turnId: "turn-2" }]]);
});

test("a manual reply keeps its quote and only the new request determines the status", () => {
  const chat = addEvents(emptyChat, [started(1, "> Start a T3 thread\n\nCan you please find the PDFs in my private folder?")]);
  assert.equal(chat.items.at(-1).replyTo, "Start a T3 thread");
  assert.equal(chat.status.label, "Grabbing PDFs…");
  assert.equal(addEvents(emptyChat, [started(1, "xyz-private-123")]).status.label, "Looking into this…");
});

test("a pending approval does not replace another request's status", () => {
  const weather = started(1, "What's tomorrow's weather?");
  const blocked = [started(2, "Write a note"), ...asks(3, "a").map(e => ({ ...e, turnId: "turn-2" }))];
  const chat = addEvents(emptyChat, [weather, ...blocked]);
  assert.equal(chat.status.label, "Checking the forecast…");
  const waiting = addEvents(chat, [{ ...ended(5), turnId: "turn-1" }]);
  assert.equal(waiting.status.label, "Waiting for your approval");
});

test("writing statuses follow the request regardless of the note-taking app", () => {
  const label = (text) => addEvents(emptyChat, [started(1, text)]).status.label;
  for (const app of ["Obsidian", "Apple Notes", "Notion"]) {
    assert.equal(label(`Take a note in ${app}`), "Jotting that down…");
    assert.equal(label(`Update my travel notes in ${app}`), "Updating your notes…");
    assert.equal(label(`Find my meeting notes in ${app}`), "Leafing through notes…");
    assert.equal(label(`Summarize my notes in ${app}`), "Pulling out the highlights…");
  }
  assert.equal(label("Jot this down"), "Jotting that down…");
  assert.equal(label("Make an outline from my notes"), "Sketching an outline…");
  assert.equal(label("Find the PDFs in my Obsidian vault"), "Grabbing PDFs…");
  assert.equal(label("Find files in my vault"), "Rounding up files…");
  assert.equal(label("Look in Obsidian for the brief"), "Looking into this…");
});

test("says in the chat that a local model goes on after a weekly limit", () => {
  const chat = addEvents(emptyChat, [started(1, "Hi"), { seq: 2, at: at(0), turnId: "turn-1", kind: "limit_reached", limit: { kind: "bot", tokens: 100 }, model: "qwen3:8b" }]);
  assert.deepEqual(chat.items.at(-1), { id: "limit2", kind: "note", label: "This Bot reached its weekly limit. qwen3:8b on this computer goes on." });
});

test("a blocked action stays visible in chat with a local explanation", () => {
  const pending = addEvents(emptyChat, [started(1, "Write a note"), { seq: 2, at: at(0), turnId: "turn-1", kind: "review_started" }]);
  assert.equal(pending.status.label, "Checking…");
  const done = addEvents(pending, [
    { ...asks(3, "blocked")[0], turnId: "turn-1", access: "rejected" },
    { seq: 4, at: at(0), kind: "tool_result", callId: "blocked", status: "denied", output: "Not run: the user set a rule that never runs write_file." },
  ]);
  const item = done.items.at(-1);
  assert.equal(hasChatCard(item), true);
  assert.equal(item.title, "Your rule blocks this action.");
  assert.notEqual(done.status.label, "Checking…");
});

test("calendar time changes require a check on replay and ordinary edits keep the normal approval", () => {
  const approval = (tool, input) => addEvents(emptyChat, [started(1, "hi"), {
    seq: 2, at: at(0), kind: "tool_call", callId: "calendar", tool: "mcp__orbit-calendar__" + tool,
    input: { account: "me@example.org", ...input }, access: "needs_approval",
  }]).items.find(item => item.kind === "approval");
  assert.deepEqual(approval("create_event", { start: at(0), end: at(15) }).calendar, {
    account: "me@example.org", target: "primary", start: at(0), end: at(15), edit: false,
  });
  assert.equal(approval("update_event", { start: at(0) }).calendar.edit, true);
  assert.equal(approval("update_event", { location: "Room 2" }).calendar, undefined);
});

test("an approved calendar change blocked by the final check shows a failure note in chat", () => {
  const chat = addEvents(emptyChat, [started(1, "hi"),
    { seq: 2, at: at(0), kind: "tool_call", callId: "c", tool: "mcp__orbit-calendar__create_event", input: {}, access: "needs_approval" },
    { seq: 3, at: at(0), kind: "waiting_approval", callId: "c", reason: "Check availability" },
    { seq: 4, at: at(0), kind: "approval_decided", callId: "c", decision: "approve" },
    { seq: 5, at: at(0), kind: "tool_started", callId: "c" },
    { seq: 6, at: at(0), kind: "tool_result", callId: "c", status: "denied", output: "Something changed" },
  ]);
  assert.match(chat.items.at(-1).label, /Calendar change blocked/);
});

test("drafts replace replayed snapshots and settle independently of concurrent chat and Stop", () => {
  const draft = (turnId, text) => ({ seq: 2, at: at(0), kind: "assistant_draft", turnId, text });
  const long = "This is the answer. ".repeat(13);
  const a = draft("turn-1", `${long}Hel`);
  const b = draft("turn-2", `${long}Still thinking`);
  const replies = chat => chat.items.filter(item => item.from === "bot").map(item => item.md);
  const paused = addEvents(emptyChat, [started(1, "one"), started(2, "two"), a, b]);
  assert.deepEqual(replies(paused), [a.text, b.text]);
  const resumed = addEvents(paused, [a, draft("turn-1", `${long}Hello`), b]);
  assert.deepEqual(replies(resumed), [`${long}Hello`, b.text]);
  const saved = addEvents(resumed, [{ ...said(3, "Hello!"), turnId: "turn-1" }, { ...ended(4), turnId: "turn-1" }]);
  assert.deepEqual(replies(saved), ["Hello!", b.text]);
  assert.deepEqual(replies(addEvents(saved, [{ ...ended(5, "cancelled"), turnId: "turn-2" }, a, b])), ["Hello!"]);
});
