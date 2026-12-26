import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createNative } = await load("/src/native/core.ts");
const { createMock } = await load("/src/core/mock.ts");
const { activityOf, gapIn, matching, runsToRead } = await load("/src/core/activity.ts");
const { textOf } = await load("/src/components/details/activity-text.ts");

const time = (minute) => `2026-12-01T09:${String(minute).padStart(2, "0")}:00.000Z`;
const routine = { id: "r1", title: "Read the news", prompt: "Read the news", schedule: { kind: "interval", everySeconds: 3600 }, paused: false };
const run = { id: "turn-1", routineId: "r1", sessionId: "s1", startedAt: time(0), outcome: "running" };
const callOf = (seq, minute, callId, access) =>
  ({ seq, at: time(minute), kind: "tool_call", callId, tool: "write_file", input: { path: `${callId}.md` }, access });
const resultOf = (seq, minute, callId, status, output = "") => ({ seq, at: time(minute), kind: "tool_result", callId, status, output });
const mockClock = (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return async (what, probe) => {
    for (let elapsed = 0; elapsed < 10_000; elapsed += 10) {
      const value = probe();
      if (value) return value;
      t.mock.timers.tick(10);
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
};

const line = (entry) => {
  switch (entry.kind) {
    case "run": return `run ${entry.run.outcome}`;
    case "tool": {
      const { state, steps, took } = entry.item;
      return `tool ${state === "done" ? took : steps.some(({ active }) => active) ? "running" : "waiting"}`;
    }
    case "approval": return `approval ${entry.item.state}`;
  }
};
const logOf = (core, id) => {
  const world = core.snapshot();
  return activityOf(world.bots.find((bot) => bot.id === id), world);
};
const linesOf = (core, id) => logOf(core, id).map(line);
const startRun = (core, botId) => {
  const { routines } = core.snapshot().bots.find(({ id }) => id === botId);
  const [{ id: routineId }] = routines;
  core.runRoutine({ botId, routineId });
  return core.snapshot().runs.at(-1);
};

async function openNative() {
  const calls = [];
  const followed = new Map();
  let list;
  let chat;
  const record = (name) => async (...input) => void calls.push([name, ...input]);
  const core = createNative({
    shell: {
      ...Object.fromEntries(["stopTurn", "stopRun", "decide", "decideRun"].map((name) => [name, record(name)])),
      follow: async (id, onUpdate) => void (chat ??= { id, onUpdate }),
      followRoutines: async (onListing) => void (list = onListing),
      followRun: async (id, onUpdate) => void followed.set(id, onUpdate),
    },
    saved: { read: () => undefined, write() {} },
    onRefused() {}, onArrived() {}, onTrouble: assert.fail, onNews() {}, onTurnEnded() {},
  });
  core.followRoutines();
  await core.load();
  const bot = core.snapshot().bots[0].id;
  const listRun = (change) => list({ routines: [{ ...routine, botId: bot }], runs: [{ ...run, ...change }] });
  listRun();
  const inRun = (...events) => followed.get("s1")({ kind: "events", events });
  followed.get("s1")({ kind: "opening", lastSeq: 0 });
  return { core, bot, calls, listRun, inRun };
}

const asks = [
  { seq: 1, at: time(0), kind: "turn_started", turnId: "turn-1", text: "Read the news" },
  callOf(2, 1, "call-1", "needs_approval"),
  { seq: 3, at: time(1), kind: "waiting_approval", callId: "call-1", reason: "Changes a file" },
];

test("the desktop log follows a run from agentd, newest first", async () => {
  const { core, bot, listRun, inRun } = await openNative();
  assert.deepEqual(linesOf(core, bot), ["run running"]);
  inRun(...asks);
  listRun({ outcome: "waiting_approval" });
  assert.deepEqual(linesOf(core, bot), ["approval open", "run waiting_approval"]);
  inRun(
    { seq: 4, at: time(2), kind: "approval_decided", callId: "call-1", decision: "approve", note: "" },
    { seq: 5, at: time(2), kind: "tool_started", callId: "call-1" },
  );
  assert.deepEqual(linesOf(core, bot), ["tool running", "approval allowed", "run waiting_approval"]);
  inRun(resultOf(6, 3, "call-1", "ok"));
  listRun({ outcome: "completed" });
  assert.deepEqual(linesOf(core, bot), ["tool Done", "approval allowed", "run completed"]);
  assert.deepEqual(logOf(core, bot).map(({ at }) => at), [time(2), time(1), time(0)].map(Date.parse));
});

test("the desktop log tells a denied call from one that was stopped", async () => {
  for (const [status, state] of [["denied", "denied"], ["cancelled", "stopped"]]) {
    const { core, bot, inRun } = await openNative();
    inRun(...asks, resultOf(4, 2, "call-1", status));
    assert.deepEqual(linesOf(core, bot), [`approval ${state}`, "run running"]);
  }
});

test("the desktop log shows an allowed call from waiting to done and a blocked call as blocked", async () => {
  const { core, bot, inRun } = await openNative();
  inRun(asks[0], callOf(2, 1, "call-1", "safe"), callOf(3, 2, "call-2", "rejected"));
  assert.deepEqual(linesOf(core, bot), ["tool Blocked", "tool waiting", "run running"]);
  inRun({ seq: 4, at: time(3), kind: "tool_started", callId: "call-1" });
  assert.deepEqual(linesOf(core, bot), ["tool Blocked", "tool running", "run running"]);
  inRun(resultOf(5, 3, "call-1", "ok"), resultOf(6, 3, "call-2", "error", "Not run: unknown tool"));
  assert.deepEqual(linesOf(core, bot), ["tool Blocked", "tool Done", "run running"]);
});

test("Stop on the desktop goes to agentd with the run it ends", async () => {
  const { core, bot, calls, listRun, inRun } = await openNative();
  inRun(...asks);
  core.stop("s1");
  assert.deepEqual(calls, [["stopRun", { sessionId: "s1", turnId: "turn-1" }]]);
  inRun(resultOf(4, 2, "call-1", "cancelled"), { seq: 5, at: time(2), kind: "turn_ended", turnId: "turn-1", status: "cancelled" });
  listRun({ outcome: "stopped" });
  assert.deepEqual(linesOf(core, bot), ["approval stopped", "run stopped"]);
});

async function openBrowser(delay = 0) {
  const core = createMock({ saved: { read: () => undefined, write() {} }, delay });
  await core.load();
  return core;
}

test("the browser log starts with simulated runs, calls and approvals, newest first", async () => {
  const core = await openBrowser();
  const logs = core.snapshot().bots.map(({ id }) => logOf(core, id));
  const lines = logs.flat().map(line);
  for (const expected of ["run completed", "run stopped", "approval allowed", "approval denied"]) assert.ok(lines.includes(expected), expected);
  assert.ok(lines.some((each) => each.startsWith("tool ")));
  for (const log of logs) {
    const times = log.map(({ at }) => at ?? 0);
    assert.deepEqual(times, times.toSorted((a, b) => b - a));
  }
});

test("a call id used in two conversations stays two entries", () => {
  const routines = [{ ...routine, schedule: { kind: "daily", time: "09:00" } }];
  const calls = { phase: "ready", items: [{ id: "call-1", kind: "tool", title: "Read a.md", app: "page", state: "done", took: "Done", steps: [] }] };
  const runs = ["s1", "s2"].map((id, index) => ({ id, routineId: "r1", startedAt: index + 1, outcome: "completed" }));
  const log = activityOf({ id: "b1", routines }, { runs, conversations: { b1: calls, s1: calls, s2: calls } });
  assert.deepEqual(log.filter(({ kind }) => kind === "tool").map(({ source }) => source), ["s2", "s1", "b1"]);
});

test("the runs that are read hold every one of the newest entries", () => {
  const routines = ["old", "busy"].map((id) => ({ ...routine, id }));
  const runs = [
    { id: "long", routineId: "old", startedAt: 0, outcome: "running" },
    ...[1, 2, 3, 4].map((at) => ({ id: `b${at}`, routineId: "busy", startedAt: at, outcome: "completed" })),
  ];
  const bot = { id: "b", routines };
  const late = { id: "call-1", kind: "tool", title: "Read a.md", app: "page", state: "done", took: "Done", steps: [], at: 9 };
  const world = { runs, conversations: { long: { phase: "ready", items: [late] }, b4: { phase: "loading" } } };
  const newest = activityOf(bot, world).slice(0, 3);
  assert.deepEqual(newest.map(({ source }) => source), ["long", "b4", "b3"]);
  const read = (conversations, after) => runsToRead(bot, { runs, conversations }, after).map(({ id }) => id);
  assert.deepEqual(read({}, 2.5), ["b4", "b3", "b2", "long"], "a run that started before the time can still hold a later entry");
  assert.deepEqual(read(world.conversations, 2.5), ["b4", "b3", "b2"], "a run that was read is not read again");
  assert.deepEqual(read(world.conversations, 2), ["b4", "b3", "b2", "b1"], "an entry can have the very time that the next run starts");
  assert.deepEqual(read(world.conversations), ["b4", "b3", "b2", "b1"], "with too few entries every run counts");
});

test("a run that could not be read while agentd was away is still unread", async () => {
  const { core, bot, inRun } = await openNative();
  const unread = () => {
    const world = core.snapshot();
    return [gapIn(world.conversations.s1), runsToRead(world.bots.find(({ id }) => id === bot), world).length];
  };
  assert.deepEqual(unread(), [null, 0]);
  core.setAgentd({ state: "unavailable", reason: "agentd stopped." });
  assert.deepEqual(unread(), ["offline", 1]);
  core.setAgentd({ state: "connected", url: "http://127.0.0.1" });
  inRun(...asks);
  core.setAgentd({ state: "unavailable", reason: "agentd stopped." });
  assert.deepEqual(unread(), [null, 0], "what was read stays read");
});

const approval = (state, title = `Send the ${state} note?`) => ({ id: state, kind: "approval", app: "Files", icon: "page", state, title, body: "", detail: "", rule: "" });
const tool = (id, title) => ({ id, kind: "tool", title, app: "page", state: "done", took: "2s", steps: [] });
const mixed = activityOf({ id: "b1", routines: [routine] }, {
  runs: [{ id: "s1", routineId: "r1", startedAt: 1, outcome: "failed" }],
  conversations: {
    b1: { phase: "ready", items: [...["open", "processing", "allowed", "denied", "stopped"].map((state) => approval(state)), tool("chat", "Read notes.md")] },
    s1: { phase: "ready", items: [tool("inside", "Open the sources"), { ...approval("denied", "Write notes.md?"), id: "write" }] },
  },
});
const found = (shown, query = "") => matching(mixed, shown, query, textOf).map(({ id }) => id).toSorted();
const all = { kind: "all" };
const approvals = (outcome = null) => ({ kind: "approval", outcome });

test("the log is filtered by kind", () => {
  assert.equal(found(all).length, 9);
  assert.deepEqual(found({ kind: "run" }), ["s1"]);
  assert.deepEqual(found({ kind: "tool" }), ["chat", "inside"]);
  assert.deepEqual(found(approvals()), ["allowed", "denied", "open", "processing", "stopped", "write"]);
});

test("approvals are filtered by outcome, and one whose answer is being sent still waits", () => {
  assert.deepEqual(found(approvals("allowed")), ["allowed"]);
  assert.deepEqual(found(approvals("denied")), ["denied", "write"]);
  assert.deepEqual(found(approvals("stopped")), ["stopped"]);
  assert.deepEqual(found(approvals("waiting")), ["open", "processing"]);
});

test("a search finds the title, the outcome and the place of an entry", () => {
  assert.deepEqual(found(all, "NOTES.md"), ["chat", "write"]);
  assert.deepEqual(found(all, "waiting for your"), ["open"]);
  assert.deepEqual(found(all, "failed"), ["s1"]);
  assert.deepEqual(found(all, "read the news"), ["inside", "s1", "write"]);
  assert.deepEqual(found(all, " denied  notes.md "), ["write"], "the words can stand apart");
  assert.deepEqual(found(all, "   "), found(all));
  assert.deepEqual(found(all, "nowhere"), []);
});

test("a filter and a search apply together", () => {
  assert.deepEqual(found({ kind: "tool" }, "notes.md"), ["chat"]);
  assert.deepEqual(found(approvals("denied"), "notes.md"), ["write"]);
  assert.deepEqual(found(approvals("allowed"), "notes.md"), []);
});

test("a log holds only what its own Bot did", async () => {
  const core = await openBrowser();
  const { bots } = core.snapshot();
  const before = bots.map(({ id }) => linesOf(core, id));
  const { id: runId } = startRun(core, bots[0].id);
  assert.equal(linesOf(core, bots[0].id).length, before[0].length + 1);
  assert.deepEqual(bots.slice(1).map(({ id }) => linesOf(core, id)), before.slice(1));
  core.stop(runId);
});

test("allow, deny and Stop in a browser run each show in the log", async (t) => {
  const until = mockClock(t);
  for (const [act, outcome, approval] of [
    [(core, runId, itemId) => core.resolveApproval({ botId: runId, itemId, allow: true }), "completed", "allowed"],
    [(core, runId, itemId) => core.resolveApproval({ botId: runId, itemId, allow: false }), "completed", "denied"],
    [(core, runId) => core.stop(runId), "stopped", "stopped"],
  ]) {
    const core = await openBrowser();
    const { id: botId } = core.snapshot().bots[0];
    const { id: runId, routineId } = startRun(core, botId);
    const mine = () => logOf(core, botId).filter((entry) => entry.routine?.id === routineId);
    const asked = await until("the approval", () => mine().find(({ kind, item }) => kind === "approval" && item.state === "open"));
    act(core, runId, asked.id);
    await until(`a run that is ${outcome}`, () => mine().some(({ kind, run: each }) => kind === "run" && each.outcome === outcome));
    assert.ok(mine().map(line).includes(`approval ${approval}`), approval);
  }
});

test("Stop in a browser chat ends the turn and says so, whether or not a tool is running", async (t) => {
  const until = mockClock(t);
  for (const [moment, reached, shown] of [
    ["thinking", (core, id) => core.snapshot().status[id]?.state === "thinking", ({ kind, label }) => kind === "note" && label === "Stopped"],
    ["running a tool", (core, id) => linesOf(core, id)[0] === "tool running", ({ kind, took }) => kind === "tool" && took === "Stopped"],
  ]) {
    const opening = openBrowser(20);
    t.mock.timers.tick(20);
    const core = await opening;
    const { id } = core.snapshot().bots[0];
    core.open(id);
    await until("the chat to open", () => core.snapshot().conversations[id].phase === "ready");
    core.send({ botId: id, text: "run the tests" });
    await until(`the Bot to be ${moment}`, () => reached(core, id));
    core.stop(id);
    assert.ok(shown(core.snapshot().conversations[id].items.at(-1)), moment);
    assert.equal(core.snapshot().status[id], undefined);
  }
});

test("Stop in a browser chat withdraws a request that waits for an answer", async (t) => {
  const until = mockClock(t);
  const core = await openBrowser();
  const { id } = core.snapshot().bots[0];
  core.send({ botId: id, text: "Book a venue" });
  await until("the request to wait", () => linesOf(core, id)[0] === "approval open" && !core.snapshot().status[id]);
  const { id: itemId } = logOf(core, id)[0];
  core.stop(id);
  assert.equal(linesOf(core, id)[0], "approval stopped");
  const { items } = core.snapshot().conversations[id];
  assert.equal(items.at(-1).label, "Stopped");
  core.resolveApproval({ botId: id, itemId, allow: true });
  core.stop(id);
  assert.equal(core.snapshot().conversations[id].items, items, "a later answer or Stop changes nothing");
});
