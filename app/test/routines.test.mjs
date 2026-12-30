import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

process.env.TZ = "America/Chicago";
const { createNative } = await load("/src/native/core.ts");
const { createMock } = await load("/src/core/mock.ts");
const { parseWhen, whenText } = await load("/src/native/schedule.ts");
const { historyOf, runsInView, summaryOf } = await load("/src/core/routines.ts");

const at = "2026-12-01T09:00:00.000Z";
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const weekdays = { kind: "cron", expression: "0 9 * * 1-5", timezone: "America/Chicago" };
const routineOf = (change) => ({ id: "r1", botId: null, title: "Read the news", prompt: "Read the news", schedule: weekdays, paused: false, ...change });
const runOf = (change) => ({ id: "turn-1", routineId: "r1", sessionId: "s1", startedAt: at, outcome: "completed", trigger: "schedule", reason: "", reply: "", ...change });
const asks = [
  { seq: 2, at, kind: "turn_started", turnId: "turn-1", text: "Read the news" },
  { seq: 3, at, kind: "tool_call", callId: "call-1", tool: "write_file", input: { path: "notes.md" }, access: "needs_approval" },
  { seq: 4, at, kind: "waiting_approval", callId: "call-1", reason: "Changes a file" },
];

async function openCore({ saved, ...answers } = {}) {
  const calls = [];
  const troubles = [];
  const written = [];
  const runs = new Map();
  let list;
  const answer = (name) => async (...input) => {
    calls.push([name, ...input]);
    return answers[name]?.(...input);
  };
  const names = ["createRoutine", "updateRoutine", "deleteRoutine", "runRoutine", "stopRun", "decideRun", "stopTurn", "decide", "forgetBot", "resetConversations"];
  const core = createNative({
    shell: {
      ...Object.fromEntries(names.map((name) => [name, answer(name)])),
      follow: async () => {},
      followRoutines: async (onListing) => void (list = onListing),
      followRun: async (id, onUpdate) => void runs.set(id, onUpdate),
    },
    saved: { read: () => saved, write: (world) => written.push(world) },
    onRefused() {},
    onArrived() {},
    onTrouble: (error) => troubles.push(error.message),
    onNews() {},
    onTurnEnded() {},
  });
  core.followRoutines();
  await core.load();
  const [bot, other] = core.snapshot().bots.map(({ id }) => id);
  const routinesOf = (id) => core.snapshot().bots.find((each) => each.id === id).routines;
  const items = (id) => core.snapshot().conversations[id].items ?? [];
  return { core, bot, other, calls, troubles, written, runs, routinesOf, items, list: (routines, runs = []) => list({ routines, runs }) };
}

test("the time of a routine is read, and written back the same way", () => {
  for (const [typed, expression, shown] of [
    ["Weekdays at 9:00 AM", "0 9 * * 1-5"],
    ["Every weekday at 8:00 AM", "0 8 * * 1-5", "Weekdays at 8:00 AM"],
    ["Fridays around 4:00 PM", "0 16 * * 5", "Fridays at 4:00 PM"],
    ["Every evening at 6pm", "0 18 * * *", "Every day at 6:00 PM"],
    ["Every day at 12:00 AM", "0 0 * * *"],
    ["Weekends at 12:00 PM", "0 12 * * 0,6"],
    ["mon, wed and fri at 14:30", "30 14 * * 1,3,5", "Mondays, Wednesdays and Fridays at 2:30 PM"],
    ["0 9 1 * *", "0 9 1 * *"],
    ["*/15 9-17 * * MON-FRI", "*/15 9-17 * * MON-FRI"],
  ]) {
    const schedule = parseWhen(typed);
    assert.deepEqual(schedule, { kind: "cron", expression, timezone: "America/Chicago" }, typed);
    assert.equal(whenText(schedule), shown ?? typed);
    assert.deepEqual(parseWhen(whenText(schedule)), schedule);
  }
  for (const [typed, everySeconds] of [["Every 2 hours", 7200], ["every minute", 60], ["Every 90 seconds", 90], ["Every 3 days", 259_200], ["Every 10 minutes", 600]]) {
    assert.deepEqual(parseWhen(typed), { kind: "interval", everySeconds });
    assert.deepEqual(parseWhen(whenText({ kind: "interval", everySeconds })), { kind: "interval", everySeconds });
  }
  const abroad = { ...weekdays, timezone: "Europe/Paris" };
  assert.equal(whenText(abroad), "Weekdays at 9:00 AM (Europe/Paris)");
  assert.deepEqual(parseWhen(whenText(abroad)), abroad);
});

test("a time that cannot be read is not guessed", () => {
  for (const typed of ["", "soon", "Weekdays", "Every morning", "Weekdays at 25:00", "Weekdays at 13 PM", "Weekdays at 9", "Blursdays at 9 AM", "Every 0.5 hours",
    "Every 0 days", "Every 0 hours", "Every 0 minutes", "every 0 seconds", "Every 00 hours"]) {
    assert.equal(parseWhen(typed), null, typed);
  }
});

test("shows the saved alert setting and edits it without changing the schedule", async () => {
  const { bot, core, calls, list, routinesOf } = await openCore();
  const nextRunAt = "2026-12-02T15:00:00.000Z";
  list([routineOf({ botId: bot, changeAlerts: true, comparisonValue: "OK", nextRunAt })]);
  const [shown] = routinesOf(bot);
  assert.equal(shown.changeAlerts, true);
  assert.equal(shown.comparisonValue, "OK");
  assert.equal(shown.nextRunAt, nextRunAt);
  await core.saveRoutine({ botId: bot, routine: { ...shown, changeAlerts: false } });
  assert.deepEqual(calls, [["updateRoutine", "r1", { changeAlerts: false }]]);
});

test("an interval of zero is refused before it reaches agentd", async () => {
  const { bot, core, calls, list } = await openCore();
  list([routineOf({ botId: bot })]);
  const routine = { title: "Read the news", when: "Every 0 hours", on: true };
  const message = /^Skydocked can't read "Every 0 hours"\. Write it like .+ or "Every 2 hours"\.$/;
  await assert.rejects(core.saveRoutine({ botId: bot, routine }), { message });
  await assert.rejects(core.saveRoutine({ botId: bot, routine: { id: "r1", ...routine } }), { message });
  assert.deepEqual(calls, []);
});

test("each routine shows under its Bot, and one without a Bot shows under the first", async () => {
  const { bot, other, core, list, routinesOf } = await openCore();
  list(
    [routineOf({ id: "r1", botId: other }), routineOf({ id: "r2", paused: true }), routineOf({ id: "r3", botId: "gone" })],
    [
      runOf({ sessionId: "s2", startedAt: "2026-12-01T10:00:00.000Z", outcome: "failed", trigger: "manual", reason: "model call failed: the model is away" }),
      runOf({ reply: "Three stories today." }),
    ],
  );
  assert.deepEqual(routinesOf(other), [{ id: "r1", title: "Read the news", when: "Weekdays at 9:00 AM", on: true }]);
  assert.deepEqual(routinesOf(bot).map(({ id, on }) => [id, on]), [["r2", false], ["r3", true]]);
  assert.deepEqual(core.snapshot().runs, [
    { id: "s1", routineId: "r1", startedAt: Date.parse(at), outcome: "completed", trigger: "schedule", reason: "", reply: "Three stories today." },
    { id: "s2", routineId: "r1", startedAt: Date.parse(at) + 3_600_000, outcome: "failed", trigger: "manual", reason: "model call failed: the model is away", reply: "" },
  ]);
});

test("the history of a routine is newest first, whatever order the runs arrive in", () => {
  const run = (id, routineId, startedAt) => ({ id, routineId, startedAt, outcome: "completed" });
  const runs = [run("b", "r1", 200), run("x", "r2", 900), run("c", "r1", 300), run("a", "r1", 100)];
  assert.deepEqual(historyOf(runs, "r1").map(({ id }) => id), ["c", "b", "a"]);
  assert.deepEqual(historyOf(runs, "r3"), []);
});

test("a linked run stays in view, also when newer runs push it down", () => {
  const history = (count) => Array.from({ length: count }, (_, i) => ({ id: `run-${count - i}`, routineId: "r1", startedAt: count - i, outcome: "completed" }));
  const ids = (runs) => runs.map(({ id }) => id);
  assert.equal(runsInView(history(25), undefined, 10).length, 10);
  assert.equal(runsInView(history(25), "missing", 20).length, 20);
  assert.equal(ids(runsInView(history(14), "run-4", 10)).at(-1), "run-4");
  assert.equal(ids(runsInView(history(15), "run-4", 10)).at(-1), "run-4");
  assert.equal(runsInView(history(3), undefined, 10).length, 3);
});

test("each run is summed up in one line that fits how it ended", () => {
  const run = (change) => ({ id: "s1", routineId: "r1", startedAt: 0, outcome: "completed", reason: "", ...change });
  const reply = (md) => ({ id: "m1", kind: "text", from: "bot", md });
  const asked = { id: "m0", kind: "text", from: "user", md: "Read the news" };
  for (const [change, items, expected] of [
    [{ reply: "## Three stories today" }, [], "Three stories today"],
    [{ reply: "Three stories today" }, [reply("Something else")], "Three stories today"],
    [{}, [asked, reply("**Two** stories\nand more")], "Two stories"],
    [{}, [asked], "Finished with no reply"],
    [{ reply: "" }, [asked, reply("An answer to a later message")], "Finished with no reply"],
    [{ outcome: "failed", reason: "model call failed: the model is away", reply: "Half done" }, [], "Model call failed: the model is away"],
    [{ outcome: "failed" }, [], "Failed with no reason given"],
    [{ outcome: "stopped", reason: "stopped by the user" }, [], "Stopped by the user"],
    [{ outcome: "stopped" }, [], "Stopped before it finished"],
    [{ outcome: "running" }, [], "Still working"],
    [{ outcome: "running", reply: "Reading the first source" }, [], "Reading the first source"],
    [{ outcome: "waiting_approval" }, [], "Open it to allow or deny the step it asks about"],
  ]) {
    assert.equal(summaryOf(run(change), items), expected, JSON.stringify(change));
  }
});

test("agentd's routines replace the ones an older Skydocked saved, and runs are not saved here", async () => {
  const first = await openCore();
  const [{ routines: _, ...rest }, ...others] = first.core.snapshot().bots;
  const saved = { bots: [{ ...rest, routines: [{ id: "r-1", title: "Old", when: "Daily", on: true }] }, ...others], conversations: {}, library: {}, apps: [] };
  const { bot, core, list, routinesOf, written } = await openCore({ saved });
  assert.deepEqual(routinesOf(bot).map(({ id }) => id), ["r-1"]);
  list([routineOf({ botId: bot })], [runOf()]);
  assert.deepEqual(routinesOf(bot).map(({ id }) => id), ["r1"]);
  assert.equal(core.snapshot().runs.length, 1);
  assert.deepEqual(written.at(-1).runs, []);
});

test("a listing that arrives before the Bots are read is kept", async () => {
  const listing = { routines: [routineOf()], runs: [] };
  const core = createNative({
    shell: { follow: async () => {}, followRoutines: async (onListing) => onListing(listing) },
    saved: { read: () => undefined, write() {} },
    onRefused() {}, onArrived() {}, onTrouble: assert.fail, onNews() {}, onTurnEnded() {},
  });
  core.followRoutines();
  await core.load();
  assert.deepEqual(core.snapshot().bots[0].routines.map(({ id }) => id), ["r1"]);
});

test("starting paused sends one create request without an active interval", async () => {
  const { bot, core, calls } = await openCore();
  await core.saveRoutine({ botId: bot, routine: { title: "Check", when: "Weekdays at 9:00 AM", on: false } });
  assert.deepEqual(calls, [["createRoutine", bot, { title: "Check", prompt: "Check", schedule: weekdays, paused: true }]]);
});

test("a new routine returns the id agentd gave it after saving", async () => {
  const { bot, core, calls } = await openCore({ createRoutine: () => "r7" });
  const id = await core.saveRoutine({ botId: bot, routine: { title: "Read the news", when: "Weekdays at 9:00 AM", on: true } });
  assert.deepEqual(calls, [["createRoutine", bot, { title: "Read the news", prompt: "Read the news", schedule: weekdays }]]);
  assert.equal(id, "r7");
});

test("a refresh while the editor is open keeps the original revision for saving and deleting", async () => {
  const { bot, core, calls, list, routinesOf } = await openCore({
    updateRoutine: async () => { throw new Error("Routine changed on another device."); },
    deleteRoutine: async () => { throw new Error("Routine changed on another device."); },
  });
  list([routineOf({ botId: bot, updatedAt: at })]);
  const [opened] = routinesOf(bot);
  list([routineOf({ botId: bot, updatedAt: "2026-12-01T09:05:00.000Z" })]);
  await assert.rejects(core.saveRoutine({ botId: bot, routine: { ...opened, on: false } }), /changed on another device/);
  await assert.rejects(core.deleteRoutine({ botId: bot, routineId: opened.id, baseUpdatedAt: opened.updatedAt }), /changed on another device/);
  assert.deepEqual(calls, [
    ["updateRoutine", "r1", { paused: true, baseUpdatedAt: at }],
    ["deleteRoutine", "r1", at],
  ]);
});

test("an edit sends only what changed, and keeps a prompt that was written elsewhere", async () => {
  const { bot, core, calls, list, routinesOf } = await openCore();
  list([routineOf({ botId: bot }), routineOf({ id: "r2", botId: bot, prompt: "A long prompt" })]);
  const [plain, special] = routinesOf(bot);
  core.saveRoutine({ botId: bot, routine: { ...plain, on: false } });
  core.saveRoutine({ botId: bot, routine: { ...plain, title: "Read it all", when: "Every 2 hours" } });
  core.saveRoutine({ botId: bot, routine: { ...special, title: "News" } });
  await settled();
  assert.deepEqual(calls, [
    ["updateRoutine", "r1", { paused: true }],
    ["updateRoutine", "r1", { title: "Read it all", prompt: "Read it all", schedule: { kind: "interval", everySeconds: 7200 } }],
    ["updateRoutine", "r2", { title: "News" }],
  ]);
});

test("a time that cannot be read, or a refusal by agentd, is reported", async () => {
  const refuse = async () => { throw new Error("the last run of this routine is still active"); };
  const { bot, core, calls, list, troubles } = await openCore({ runRoutine: refuse });
  list([routineOf({ botId: bot })]);
  await assert.rejects(core.saveRoutine({ botId: bot, routine: { title: "News", when: "soon", on: true } }), { message: /^Skydocked can't read "soon"\. Write it like/ });
  core.runRoutine({ botId: bot, routineId: "r1" });
  await settled();
  assert.deepEqual(calls, [["runRoutine", "r1"]]);
  assert.deepEqual(troubles, ["the last run of this routine is still active"]);
});

test("a run that waits is followed, decided and stopped in its own session", async () => {
  const { bot, core, calls, items, list, runs } = await openCore();
  list([routineOf({ botId: bot })], [runOf({ outcome: "waiting_approval" })]);
  runs.get("s1")({ kind: "opening", lastSeq: 0 });
  runs.get("s1")({ kind: "events", events: asks });
  const approval = () => items("s1").find(({ kind }) => kind === "approval");
  assert.equal(approval().state, "open");
  core.resolveApproval({ botId: "s1", itemId: "call-1", allow: false });
  assert.equal(approval().state, "processing");
  core.stop("s1");
  assert.deepEqual(calls, [
    ["decideRun", { sessionId: "s1", callId: "call-1", allow: false }],
    ["stopRun", { sessionId: "s1", turnId: "turn-1" }],
  ]);
  list([routineOf({ botId: bot })], [runOf({ outcome: "stopped" })]);
  assert.equal(approval().state, "processing", "a new listing keeps what the run shows");
});

test("a finished run is read only when somebody looks at it", async () => {
  const { bot, core, items, list, runs } = await openCore();
  list([routineOf({ botId: bot })], [runOf()]);
  assert.equal(runs.size, 0);
  core.openRun("s1");
  core.openRun("unknown");
  assert.deepEqual([...runs.keys()], ["s1"]);
  runs.get("s1")({ kind: "opening", lastSeq: 4 });
  runs.get("s1")({ kind: "events", events: asks });
  assert.equal(items("s1").length, 3);
});

test("a deleted Bot takes its routines along, and Start over keeps only those without a Bot", async () => {
  const { bot, other, core, calls, list, routinesOf } = await openCore();
  list([routineOf({ botId: bot }), routineOf({ id: "r2", botId: other }), routineOf({ id: "r3" })], [runOf()]);
  await core.deleteBot(bot);
  assert.deepEqual(routinesOf(other).map(({ id }) => id), ["r2", "r3"]);
  assert.deepEqual(calls, [["forgetBot", bot]]);
  core.reset();
  await settled();
  assert.deepEqual(core.snapshot().bots.flatMap(({ routines }) => routines.map(({ id }) => id)), ["r3"]);
  assert.deepEqual(core.snapshot().runs, []);
});

test("a listing sent before agentd heard of a deleted Bot does not bring its routines back", async () => {
  const stale = (bot) => [[routineOf({ botId: bot })], [runOf()]];
  const { bot, other, core, list, routinesOf } = await openCore();
  list(...stale(bot));
  await core.deleteBot(bot);
  list(...stale(bot));
  assert.deepEqual([routinesOf(other), core.snapshot().runs], [[], []]);

  let refuse;
  const failing = await openCore({ forgetBot: () => new Promise((_, reject) => (refuse = reject)) });
  failing.list(...stale(failing.bot));
  const deleting = failing.core.deleteBot(failing.bot);
  failing.list(...stale(failing.bot));
  assert.deepEqual(failing.routinesOf(failing.other), []);
  refuse(new Error("no answer"));
  await assert.rejects(deleting, /no answer/);
  assert.equal(failing.routinesOf(failing.bot).length, 1, "a routine that agentd kept stays with its Bot");
  assert.deepEqual(failing.routinesOf(failing.other), []);
});

test("the browser still plays simulated runs of its own", async () => {
  const core = createMock({ saved: { read: () => undefined, write() {} }, delay: 0 });
  await core.load();
  const { id: botId, routines: [routine] } = core.snapshot().bots.find(({ routines }) => routines.length > 0);
  core.runRoutine({ botId, routineId: routine.id });
  const run = core.snapshot().runs.at(-1);
  assert.deepEqual([run.routineId, run.outcome], [routine.id, "running"]);
  core.stop(run.id);
});
