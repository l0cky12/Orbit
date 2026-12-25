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

async function launch({ storage, memory }, { isNew = false, onTrouble = () => {}, ...changed } = {}) {
  const interview = createInterview({ storage: () => storage, memory: { ...memory, ...changed }, onSaid() {}, onTrouble });
  if (isNew) interview.start();
  await interview.resume();
  return interview;
}

async function factsIn({ memory }) {
  return (await memory.listMemories("")).map(({ category, subject, text }) => [category, subject, text]).sort();
}

const lastLine = (interview) => interview.get().items.at(-1).md;

test("a new Orbit has one Chief of Staff and nothing else", async () => {
  const core = createMock({ saved: { read: freshWorld, write() {} }, delay: 0 });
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
  const interview = await launch(disk, { isNew: true });
  for (const [index, answer] of ANSWERS.entries()) {
    assert.equal(interview.get().question, index);
    assert.equal(lastLine(interview), QUESTIONS[index].ask);
    await interview.answer(answer);
  }
  assert.equal(interview.get().question, null);
  const expected = QUESTIONS.map(({ fact }, index) => [fact.category, fact.subject, ANSWERS[index]]).sort();
  assert.deepEqual(await factsIn(disk), expected);

  const reopened = await launch(disk);
  assert.deepEqual(reopened.get().items, []);
  assert.deepEqual(await factsIn(disk), expected);
});

test("an interview that was cut off goes on with the open question and repeats no answer", async () => {
  const disk = computer();
  await (await launch(disk, { isNew: true })).answer(ANSWERS[0]);
  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 1);
  assert.equal(lastLine(reopened), QUESTIONS[1].ask);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("the answers are kept in the memory only", async () => {
  const disk = computer();
  await (await launch(disk, { isNew: true })).answer(ANSWERS[0]);
  assert.equal(disk.written().includes(ANSWERS[0]), false);
});

test("an answer that cannot be saved is asked for again", async () => {
  const disk = computer();
  let works = false;
  const addMemory = async (fact) => {
    if (!works) throw new Error("agentd is not running");
    return disk.memory.addMemory(fact);
  };
  const interview = await launch(disk, { isNew: true, addMemory });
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
  const interview = await launch(disk, { isNew: true, addMemory: () => new Promise((resolve) => { save = resolve; }) });
  const first = interview.answer(ANSWERS[0]);
  assert.equal(await interview.answer(ANSWERS[0]), false);
  interview.skipAll();
  while (!save) await Promise.resolve();
  save();
  await first;
  assert.equal(interview.get().question, 1);
});

test("an answer that was saved just before Orbit closed is not asked for again", async () => {
  const disk = computer();
  const savedThenClosed = async (fact) => {
    await disk.memory.addMemory(fact);
    return new Promise(() => {});
  };
  void (await launch(disk, { isNew: true, addMemory: savedThenClosed })).answer(ANSWERS[0]);
  while ((await factsIn(disk)).length < 1) await Promise.resolve();

  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 1);
  reopened.skipAll();
  assert.match(lastLine(reopened), /Your answers are in Memory/);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("a fact that the user added in the meantime is kept, and the answer adds no second one", async () => {
  const disk = computer();
  let works = false;
  const addMemory = (fact) => (works ? disk.memory.addMemory(fact) : Promise.reject(new Error("agentd is not running")));
  const interview = await launch(disk, { isNew: true, addMemory });
  await assert.rejects(interview.answer(ANSWERS[0]));
  await disk.memory.addMemory({ ...QUESTIONS[0].fact, text: "Added in Memory" });
  works = true;
  await interview.answer(ANSWERS[0]);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", "Added in Memory"]]);
  assert.match(interview.get().items.at(-2).md, /so I kept it/);
  assert.equal(interview.get().question, 1);
});

test("an answer that is still being saved when Orbit opens again is not saved twice", async () => {
  const disk = computer();
  let arrive;
  const slow = (fact) => new Promise((resolve) => { arrive = () => resolve(disk.memory.addMemory(fact)); });
  void (await launch(disk, { isNew: true, addMemory: slow })).answer(ANSWERS[0]);
  while (!arrive) await Promise.resolve();
  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 0);
  arrive();
  while ((await factsIn(disk)).length < 1) await Promise.resolve();
  await reopened.answer(ANSWERS[0]);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
  assert.equal(reopened.get().question, 1);
});

test("an answer waits for a memory that can be read", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true, listMemories: () => Promise.reject(new Error("agentd is not running")) });
  await assert.rejects(interview.answer(ANSWERS[0]), /agentd is not running/);
  assert.equal(interview.get().question, 0);
  assert.deepEqual(await factsIn(disk), []);
});

test("an older tab does not bring back an interview that was skipped", async () => {
  const disk = computer();
  const older = await launch(disk, { isNew: true });
  (await launch(disk)).skipAll();
  await older.answer(ANSWERS[0]);
  assert.equal(older.get().question, null);
  assert.equal((await launch(disk)).get().question, null);
});

test("an interview that is gone on with twice at once says its last line once", async () => {
  const disk = computer();
  await (await launch(disk, { isNew: true })).answer(ANSWERS[0]);
  for (const { fact } of QUESTIONS.slice(1)) await disk.memory.addMemory({ ...fact, text: "Known" });
  const interview = createInterview({ storage: () => disk.storage, memory: disk.memory, onSaid() {}, onTrouble() {} });
  await Promise.all([interview.resume(), interview.resume()]);
  assert.equal(interview.get().items.length, 1);
  assert.match(lastLine(interview), /Your answers are in Memory/);
});

test("an interview that ended for a real message does not come back, even with an answer on its way", async () => {
  const disk = computer();
  let save;
  const addMemory = (fact) => new Promise((resolve) => { save = () => resolve(disk.memory.addMemory(fact)); });
  const interview = await launch(disk, { isNew: true, addMemory });
  const answered = interview.answer(ANSWERS[0]);
  while (!save) await Promise.resolve();
  interview.end();
  save();
  await answered;
  assert.equal(interview.get().question, null);
  assert.equal((await factsIn(disk)).length, 1);
  assert.deepEqual((await launch(disk)).get().items, []);
});

test("ending an interview that never began leaves no trace", async () => {
  const disk = computer();
  (await launch(disk)).end();
  assert.equal(disk.written(), "");
});

test("a position that cannot be saved is reported", async () => {
  const disk = computer();
  const troubles = [];
  const storage = { ...disk.storage, setItem() { throw new Error("full"); } };
  await launch({ ...disk, storage }, { isNew: true, onTrouble: (trouble) => troubles.push(trouble) });
  assert.ok(troubles.length > 0);
});

test("an interview goes on when the memory cannot be read", async () => {
  const disk = computer();
  await (await launch(disk, { isNew: true })).answer(ANSWERS[0]);
  const reopened = await launch(disk, { listMemories: () => Promise.reject(new Error("agentd is not running")) });
  assert.equal(reopened.get().question, 1);
});

const openMemories = (storage) =>
  createSampleMemories([], openDocument({ storage: () => storage, key: "memories", version: 1, parse: parseMemories, onTrouble() {} }));

test("the browser keeps its memory after a reload", async () => {
  const { storage } = computer();
  const open = () => openMemories(storage);
  const first = open();
  await first.addMemory({ text: "Ada", category: "user_profile" });
  await first.addMemory({ text: "Early", category: "behavior", subject: "Hours" });
  await first.deleteMemory(1);
  await open().addMemory({ text: "Late", category: "behavior" });
  assert.deepEqual((await open().listMemories("")).map(({ id, text, subject }) => [id, text, subject]), [[3, "Late", null], [2, "Early", "Hours"]]);
});

test("two tabs keep the facts of each other", async () => {
  const { storage } = computer();
  const [first, second] = [openMemories(storage), openMemories(storage)];
  await first.addMemory({ text: "Ada", category: "user_profile" });
  await second.addMemory({ text: "Early", category: "behavior" });
  const kept = await first.listMemories("");
  assert.deepEqual(kept.map(({ id, text }) => [id, text]), [[2, "Early"], [1, "Ada"]]);
});

test("a browser that refuses to save leaves the question open", async () => {
  const { storage } = computer();
  const full = { ...storage, setItem() { throw new Error("full"); } };
  const interview = await launch({ storage, memory: openMemories(full) }, { isNew: true });
  await assert.rejects(interview.answer(ANSWERS[0]), /did not save/);
  assert.equal(interview.get().question, 0);
  assert.deepEqual(await openMemories(full).listMemories(""), []);
});

test("one skipped question saves nothing and leads to the next one", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true });
  interview.skipQuestion();
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), []);
});

test("a skipped interview does not come back", async () => {
  const disk = computer();
  (await launch(disk, { isNew: true })).skipAll();
  const reopened = await launch(disk, { isNew: true });
  assert.equal(reopened.get().question, null);
  assert.deepEqual(reopened.get().items, []);
  assert.deepEqual(await factsIn(disk), []);
});

test("an Orbit that was used before is not interviewed", async () => {
  const interview = await launch(computer());
  assert.equal(interview.get().question, null);
  assert.deepEqual(interview.get().items, []);
});
