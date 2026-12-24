import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { freshWorld } = await load("/src/core/fresh.ts");
const { createInterview, QUESTIONS } = await load("/src/core/interview.ts");
const { createSampleMemories, parseMemories } = await load("/src/core/memories/sample.ts");
const { createMock } = await load("/src/core/mock.ts");
const { parseWorld } = await load("/src/core/saved.ts");
const { openDocument } = await load("/src/lib/storage.ts");

const ANSWERS = ["Ada Example", "Ada", "Keep answers short", "I work in the mornings"];

function computer() {
  const texts = new Map();
  const storage = { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
  return {
    memory: createSampleMemories([]),
    storage,
    written: () => [...texts.values()].join(),
  };
}

function launch({ storage, memory }, { isNew = false, addMemory = memory.addMemory } = {}) {
  const interview = createInterview({ storage: () => storage, memory: { ...memory, addMemory }, onSaid() {} });
  interview.begin(isNew);
  return interview;
}

async function factsIn({ memory }) {
  return (await memory.listMemories("")).map(({ category, subject, text }) => [category, subject, text]).sort();
}

const lastLine = (interview) => interview.get().items.at(-1).md;

test("a new Orbit has one Chief of Staff and nothing else", async () => {
  const core = createMock({ saved: { read: freshWorld, write() {} }, first: freshWorld });
  await core.load();
  const { bots, conversations, library, apps } = core.snapshot();
  assert.deepEqual(bots.map(({ name, tasks, routines, preview }) => [name, tasks, routines, preview]), [["Chief of Staff", [], [], ""]]);
  assert.deepEqual(Object.values(conversations).flatMap((conversation) => conversation.items ?? []), []);
  assert.deepEqual(Object.values(library).flat(), []);
  assert.ok(apps.every(({ on }) => !on));
});

test("a new world survives being saved and read", () => {
  assert.deepEqual(parseWorld(JSON.parse(JSON.stringify(freshWorld()))), freshWorld());
});

test("the Chief of Staff asks one question at a time and every answer is remembered", async () => {
  const disk = computer();
  const interview = launch(disk, { isNew: true });
  for (const [index, answer] of ANSWERS.entries()) {
    assert.equal(interview.get().question, index);
    assert.equal(lastLine(interview), QUESTIONS[index].ask);
    await interview.answer(answer);
  }
  assert.equal(interview.get().question, null);
  const expected = QUESTIONS.map(({ fact }, index) => [fact.category, fact.subject, ANSWERS[index]]).sort();
  assert.deepEqual(await factsIn(disk), expected);

  const reopened = launch(disk);
  assert.deepEqual(reopened.get().items, []);
  assert.deepEqual(await factsIn(disk), expected);
});

test("an interview that was cut off goes on with the open question and repeats no answer", async () => {
  const disk = computer();
  await launch(disk, { isNew: true }).answer(ANSWERS[0]);
  const reopened = launch(disk);
  assert.equal(reopened.get().question, 1);
  assert.equal(lastLine(reopened), QUESTIONS[1].ask);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("the answers are kept in the memory only", async () => {
  const disk = computer();
  await launch(disk, { isNew: true }).answer(ANSWERS[0]);
  assert.equal(disk.written().includes(ANSWERS[0]), false);
});

test("an answer that cannot be saved is asked for again", async () => {
  const disk = computer();
  let works = false;
  const addMemory = async (fact) => {
    if (!works) throw new Error("agentd is not running");
    return disk.memory.addMemory(fact);
  };
  const interview = launch(disk, { isNew: true, addMemory });
  await assert.rejects(interview.answer(ANSWERS[0]), /agentd is not running/);
  assert.equal(interview.get().question, 0);
  works = true;
  await interview.answer(ANSWERS[0]);
  assert.equal(interview.get().question, 1);
  assert.equal((await factsIn(disk)).length, 1);
});

test("a second answer waits until the first one is saved", async () => {
  const disk = computer();
  let save;
  const interview = launch(disk, { isNew: true, addMemory: () => new Promise((resolve) => { save = resolve; }) });
  const first = interview.answer(ANSWERS[0]);
  assert.equal(await interview.answer(ANSWERS[0]), false);
  interview.skipAll();
  while (!save) await Promise.resolve();
  save();
  await first;
  assert.equal(interview.get().question, 1);
});

test("an answer that was saved just before Orbit closed is replaced by the next one", async () => {
  const disk = computer();
  await disk.memory.addMemory({ ...QUESTIONS[0].fact, text: "An older name" });
  const savedThenClosed = async (fact) => {
    await disk.memory.addMemory(fact);
    return new Promise(() => {});
  };
  void launch(disk, { isNew: true, addMemory: savedThenClosed }).answer("Adda Exampel");
  while ((await factsIn(disk)).length < 2) await Promise.resolve();

  const reopened = launch(disk);
  assert.equal(reopened.get().question, 0);
  await reopened.answer(ANSWERS[0]);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]], ["user_profile", "Name", "An older name"]]);
  assert.equal(disk.written().includes("Adda"), false);
});

test("the browser keeps its memory after a reload", async () => {
  const { storage } = computer();
  const open = () => createSampleMemories([], openDocument({ storage: () => storage, key: "memories", version: 1, parse: parseMemories, onTrouble() {} }));
  const first = open();
  await first.addMemory({ text: "Ada", category: "user_profile" });
  await first.addMemory({ text: "Early", category: "behavior", subject: "Hours" });
  await first.deleteMemory(1);
  await open().addMemory({ text: "Late", category: "behavior" });
  assert.deepEqual((await open().listMemories("")).map(({ id, text, subject }) => [id, text, subject]), [[3, "Late", null], [2, "Early", "Hours"]]);
});

test("one skipped question saves nothing and leads to the next one", async () => {
  const disk = computer();
  const interview = launch(disk, { isNew: true });
  interview.skipQuestion();
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), []);
});

test("a skipped interview does not come back", async () => {
  const disk = computer();
  launch(disk, { isNew: true }).skipAll();
  const reopened = launch(disk, { isNew: true });
  assert.equal(reopened.get().question, null);
  assert.deepEqual(reopened.get().items, []);
  assert.deepEqual(await factsIn(disk), []);
});

test("an Orbit that was used before is not interviewed", () => {
  const interview = launch(computer());
  assert.equal(interview.get().question, null);
  assert.deepEqual(interview.get().items, []);
});
