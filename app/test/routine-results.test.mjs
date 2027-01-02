import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.requestAnimationFrame ??= setImmediate;
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
globalThis.location ??= new URL("http://localhost/");
const { createRunResults } = await load("/src/core/routine-results.ts");

const each = { botId: "pip", runId: "run-1" };
const ready = (items = []) => ({ phase: "ready", items });
const text = (md, from = "bot") => ({ id: md, kind: "text", from, md });

function setup(run, { chat = ready(), messages, patience = 20 } = {}) {
  const state = {
    world: { phase: "ready", runs: [{ id: "run-1", outcome: "completed", ...run }], conversations: { pip: chat, ...(messages && { "run-1": messages }) } },
    started: [each],
  };
  const results = [];
  const opened = [];
  const check = createRunResults({
    world: () => state.world,
    started: () => state.started,
    openRun: (id) => opened.push(id),
    onResult(started, said) {
      results.push(said);
      state.started = state.started.filter((one) => one !== started);
      check();
    },
    patience,
  });
  return { state, results, opened, check };
}

test("a run that works or waits has no result yet", () => {
  for (const outcome of ["running", "waiting_approval"]) {
    const { results, check } = setup({ outcome });
    check();
    assert.deepEqual(results, []);
  }
});

test("a finished run gives its last reply once", () => {
  const { results, check } = setup({}, { messages: ready([text("Looking."), text("Two meetings today.")]) });
  check();
  check();
  assert.deepEqual(results, ["Two meetings today."]);
});

test("a result waits for the chat of the Bot", () => {
  const { state, results, check } = setup({}, { chat: { phase: "loading" }, messages: ready([text("Done.")]) });
  check();
  assert.deepEqual(results, []);
  state.world = { ...state.world, conversations: { ...state.world.conversations, pip: ready() } };
  check();
  assert.deepEqual(results, ["Done."]);
});

test("a reply that agentd cut short is read in full, and its start is used when the rest never comes", async () => {
  const late = setup({ reply: "Two meet" });
  late.check();
  late.check();
  assert.deepEqual(late.opened, ["run-1"]);
  late.state.world = { ...late.state.world, conversations: { pip: ready(), "run-1": ready([text("Two meetings today.")]) } };
  late.check();
  assert.deepEqual(late.results, ["Two meetings today."]);

  const lost = setup({ reply: "Two meet" });
  lost.check();
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual(lost.results, ["Two meet"]);
});

test("notes, runs in progress and muted Bots are saved, and a page that an older version lacks is not", async () => {
  const { savedPart, parseView, firstView } = await load("/src/ui/state.ts");
  const note = { id: "note-1", after: "m1", routineId: "r1", runId: "run-1", title: "Morning brief", lead: "Ran", text: "Two meetings today." };
  const started = { ...each, routineId: "r1", title: "Morning brief" };
  const view = { ...firstView, replyTargets: {}, tab: "routines", chatNotes: { pip: [note] }, startedRuns: [started], mutedBots: ["pip"] };
  const back = parseView(JSON.parse(JSON.stringify(savedPart(view))));
  assert.deepEqual(back.chatNotes, { pip: [note] });
  assert.deepEqual(back.startedRuns, [started]);
  assert.deepEqual(back.mutedBots, ["pip"]);
  assert.equal(back.tab, "activity");
});

test("a note comes after the message it followed, and last when that message is gone", async () => {
  const { withNotes } = await load("/src/ui/routine-results.ts");
  const note = (id, after) => ({ id, after, routineId: "r-1", title: "Brief", lead: "Ran", text: id });
  const order = (notes) => withNotes([text("a"), text("b")], notes, 0).map(({ id }) => id).filter((id) => !id.endsWith("-line"));
  assert.deepEqual(order([note("n1", "a"), note("n2", "gone"), note("n3", "b"), note("n4", "gone")]), ["a", "n1", "b", "n2", "n3", "n4"]);
  assert.deepEqual(order([note("n1", "")]), ["n1", "a", "b"]);
});
