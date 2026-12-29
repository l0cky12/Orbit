import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { freshWorld } = await load("/src/core/fresh.ts");
const { createInterview, QUESTIONS } = await load("/src/core/interview.ts");
const { createSampleMemories, parseMemories } = await load("/src/core/memories/sample.ts");
const { createMock } = await load("/src/core/mock.ts");
const { parseWorld } = await load("/src/core/saved.ts");
const { openDocument } = await load("/src/lib/storage.ts");

const ANSWERS = ["Ada Example", "Pip"];

function computer() {
  const texts = new Map();
  const storage = { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
  return {
    memory: createSampleMemories([]),
    storage,
    written: () => [...texts.values()].join(),
    names: [],
  };
}

const open = ({ storage, memory, names }, { onTrouble = () => {}, onSaving = () => {}, onRefused = () => {}, written = async () => true, addMemory = memory.addMemory, nameBot = async (name) => void names.push(name) } = {}) =>
  createInterview({ storage: () => storage, written, memory: { addMemory }, nameBot, onSaid() {}, onSaving, onRefused, onTrouble });

async function launch(disk, { isNew = false, ...options } = {}) {
  const interview = open(disk, options);
  if (isNew) interview.start();
  await interview.resume();
  return interview;
}

async function factsIn({ memory }) {
  return (await memory.listMemories("")).map(({ category, subject, text }) => [category, subject, text]).sort();
}

/** A memory that saves each fact only once `land` is called, as when agentd is slow. */
function slowMemory(disk) {
  const waiting = [];
  return {
    addMemory: (fact) => new Promise((resolve) => waiting.push(() => resolve(disk.memory.addMemory(fact)))),
    async land() {
      await new Promise(setImmediate);
      waiting.splice(0).forEach((save) => save());
      await new Promise(setImmediate);
    },
  };
}

const lastLine = (interview) => interview.get().items.at(-1).md;

test("a fresh install has exactly one Bot, the Chief of Staff, and nothing else", async () => {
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

test("a fresh install asks for the name of the user, then for the name of the Bot, and keeps both", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true });
  assert.deepEqual(QUESTIONS.map(({ ask }) => ask), ["What's your name?", "What would you like to call me?"]);
  assert.equal(lastLine(interview), QUESTIONS[0].ask);
  await interview.answer(ANSWERS[0]);
  assert.deepEqual([await factsIn(disk), disk.names], [[["user_profile", "Name", ANSWERS[0]]], []]);

  assert.equal(lastLine(interview), QUESTIONS[1].ask);
  await interview.answer(ANSWERS[1]);
  assert.equal(interview.get().question, null);
  assert.deepEqual([await factsIn(disk), disk.names], [[["user_profile", "Name", ANSWERS[0]]], [ANSWERS[1]]]);

  const reopened = await launch(disk);
  assert.deepEqual(reopened.get().items, []);
  assert.deepEqual([(await factsIn(disk)).length, disk.names], [1, [ANSWERS[1]]]);
});

test("a skipped question leaves the Bot its name", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true });
  await interview.answer(ANSWERS[0]);
  interview.skipQuestion();
  assert.equal(interview.get().question, null);
  assert.deepEqual(disk.names, []);
});

test("a Bot takes a name on one line, and a name that is too long is given back", async () => {
  const disk = computer();
  const refused = [];
  const interview = await launch(disk, { isNew: true, onRefused: (answer, error) => refused.push([answer, error.message]) });
  interview.skipQuestion();
  const long = "a".repeat(41);
  await interview.answer(long);
  assert.deepEqual(refused, [[long, "A name can have at most 40 characters"]]);
  assert.equal(interview.get().question, 1);
  await interview.answer(" Pip \n the  second ");
  assert.deepEqual(disk.names, ["Pip the second"]);
  assert.equal(interview.get().question, null);
});

test("a Bot name that agentd refuses is given back, and its question stays open", async () => {
  const disk = computer();
  const refused = [];
  const nameBot = () => Promise.reject(new Error("agentd is not running"));
  const interview = await launch(disk, { isNew: true, nameBot, onRefused: (answer, error) => refused.push([answer, error.message]) });
  interview.skipQuestion();
  await interview.answer(ANSWERS[1]);
  assert.deepEqual(refused, [[ANSWERS[1], "agentd is not running"]]);
  assert.equal(interview.get().question, 1);
});

test("a Bot name that was on its way when Skydocked closed is given again at the next launch", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true, nameBot: () => new Promise(() => {}) });
  interview.skipQuestion();
  void interview.answer(ANSWERS[1]);
  const reopened = await launch(disk);
  assert.deepEqual([reopened.get().question, disk.names], [null, [ANSWERS[1]]]);
});

test("an answer to a question of an older Skydocked never becomes the name of the Bot", async () => {
  for (const [settled, open] of [[0, 0], [1, 1], [2, null], [3, null]]) {
    const disk = computer();
    openDocument({ storage: () => disk.storage, key: "interview", version: 1, parse: (value) => value, onTrouble() {} })
      .write({ settled, remembers: settled > 0, ended: false, pending: "Keep answers short" });
    const interview = await launch(disk);
    assert.equal(interview.get().question, open, `settled: ${settled}`);
    assert.deepEqual([await factsIn(disk), disk.names], [[], []], `settled: ${settled}`);
  }
});

test("an interview that was cut off goes on with the open question and repeats no answer", async () => {
  const disk = computer();
  await (await launch(disk, { isNew: true })).answer(ANSWERS[0]);
  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 1);
  assert.equal(lastLine(reopened), QUESTIONS[1].ask);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an answer that is saved is kept in the memory only", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  void (await launch(disk, { isNew: true, addMemory: slow.addMemory })).answer(ANSWERS[0]);
  assert.equal(disk.written().includes(ANSWERS[0]), true);
  await slow.land();
  assert.equal(disk.written().includes(ANSWERS[0]), false);
});

test("an answer that cannot be saved is given back and its question stays open", async () => {
  const disk = computer();
  const refused = [];
  let works = false;
  const addMemory = (fact) => (works ? disk.memory.addMemory(fact) : Promise.reject(new Error("agentd is not running")));
  const interview = await launch(disk, { isNew: true, addMemory, onRefused: (answer, error) => refused.push([answer, error.message]) });
  await interview.answer(ANSWERS[0]);
  assert.deepEqual(refused, [[ANSWERS[0], "agentd is not running"]]);
  assert.equal(interview.get().question, 0);
  assert.equal(lastLine(interview), QUESTIONS[0].ask);
  assert.equal(disk.written().includes(ANSWERS[0]), false);
  works = true;
  await interview.answer("Ada Corrected");
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", "Ada Corrected"]]);
});

test("an answer is shown at once, and nothing else counts until it is saved", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  const interview = await launch(disk, { isNew: true, addMemory: slow.addMemory });
  void interview.answer(ANSWERS[0]);
  assert.equal(lastLine(interview), ANSWERS[0]);
  await interview.answer("Someone else");
  interview.skipQuestion();
  await slow.land();
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an answer that was saved just before Skydocked closed is not asked for again", { timeout: 2_000 }, async () => {
  const disk = computer();
  const saved = Promise.withResolvers();
  const savedThenClosed = async (fact) => {
    await disk.memory.addMemory(fact);
    saved.resolve();
    return new Promise(() => {});
  };
  void (await launch(disk, { isNew: true, addMemory: savedThenClosed })).answer(ANSWERS[0]);
  await saved.promise;

  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 1);
  reopened.skipAll();
  assert.match(lastLine(reopened), /What I know about you is in Memory/);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an answer that is still on its way when Skydocked opens again is saved once, and the next question is open", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  void (await launch(disk, { isNew: true, addMemory: slow.addMemory })).answer(ANSWERS[0]);
  const cleared = [];
  const reopened = await launch(disk, { onSaving: (answer) => cleared.push(answer) });
  assert.deepEqual(cleared, [ANSWERS[0]]);
  assert.equal(reopened.get().question, 1);
  await reopened.answer(ANSWERS[1]);
  await slow.land();
  assert.deepEqual([await factsIn(disk), disk.names], [[["user_profile", "Name", ANSWERS[0]]], [ANSWERS[1]]]);
});

test("an answer reaches the memory only after the disk knows that it is on its way", async () => {
  const window = computer();
  const disk = { ...computer(), memory: window.memory };
  let flush;
  const flushed = new Promise((resolve) => {
    flush = () => {
      disk.storage.setItem("interview", window.storage.getItem("interview"));
      resolve(true);
    };
  });
  const interview = await launch(window, { isNew: true, written: () => flushed });
  void interview.answer(ANSWERS[0]);
  await new Promise(setImmediate);
  assert.equal(interview.get().saving, true);
  assert.deepEqual(await factsIn(window), []);

  flush();
  await new Promise(setImmediate);
  assert.deepEqual(await factsIn(window), [["user_profile", "Name", ANSWERS[0]]]);
  const reopened = await launch(disk);
  assert.equal(reopened.get().question, 1);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an answer that the disk refuses is given back and does not reach the memory", async () => {
  const disk = computer();
  const refused = [];
  let works = false;
  const interview = await launch(disk, { isNew: true, written: async () => works, onRefused: (answer, error) => refused.push([answer, error.message]) });
  await interview.answer(ANSWERS[0]);
  assert.deepEqual(refused, [[ANSWERS[0], "Skydocked could not save your answer on this computer"]]);
  assert.equal(interview.get().question, 0);
  assert.equal(lastLine(interview), QUESTIONS[0].ask);
  assert.deepEqual(await factsIn(disk), []);
  works = true;
  await interview.answer(ANSWERS[0]);
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

for (const [how, end] of [["lands", (save) => save()], ["is refused", (_save, refuse) => refuse(new Error("agentd is not running"))]]) {
  test(`an answer that ${how} late leaves the next answer of another tab on its way`, async () => {
    const disk = computer();
    let finish;
    const addMemory = () => new Promise((save, refuse) => {
      finish = () => end(save, refuse);
    });
    const older = await launch(disk, { isNew: true, addMemory });
    const newer = await launch(disk);
    const late = older.answer(ANSWERS[0]);
    await new Promise(setImmediate);
    await newer.answer("Someone else");
    void (await launch(disk, { nameBot: () => new Promise(() => {}) })).answer(ANSWERS[1]);
    finish();
    await late;
    const reopened = await launch(disk);
    assert.equal(reopened.get().question, null);
    assert.deepEqual([await factsIn(disk), disk.names], [[["user_profile", "Name", ANSWERS[0]]], [ANSWERS[1]]]);
  });
}

test("a tab that answers while another one is saving takes the answer of the other", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  const second = await launch(disk, { isNew: true });
  void (await launch(disk, { addMemory: slow.addMemory })).answer(ANSWERS[0]);
  await second.answer("Someone else");
  await slow.land();
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
  assert.equal(second.get().question, 1);
});

test("an older tab saves nothing for a question that another tab has passed", async () => {
  const disk = computer();
  const older = await launch(disk, { isNew: true });
  const newer = await launch(disk);
  newer.skipQuestion();
  await older.answer("What is on today?");
  assert.equal(older.get().question, 1);
  newer.skipAll();
  await older.answer("What is on today?");
  assert.equal(older.get().question, null);
  assert.deepEqual(await factsIn(disk), []);
  assert.equal((await launch(disk)).get().question, null);
});

test("an interview that is gone on with twice at once sends the waiting answer once", async () => {
  const disk = computer();
  void (await launch(disk, { isNew: true, addMemory: slowMemory(disk).addMemory })).answer(ANSWERS[0]);
  const sent = [];
  const memory = { ...disk.memory, addMemory: (fact) => (sent.push(fact.text), disk.memory.addMemory(fact)) };
  const interview = open({ ...disk, memory });
  await Promise.all([interview.resume(), interview.resume()]);
  assert.deepEqual(sent, [ANSWERS[0]]);
  assert.equal(interview.get().question, 1);
});

test("an interview that ended for a real message does not come back, even with an answer on its way", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  const interview = await launch(disk, { isNew: true, addMemory: slow.addMemory });
  void interview.answer(ANSWERS[0]);
  interview.end();
  await slow.land();
  assert.equal(interview.get().question, null);
  assert.equal((await factsIn(disk)).length, 1);
  assert.deepEqual((await launch(disk)).get().items, []);
});

test("an answer on its way when the interview ends is saved by the next launch, which asks nothing", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true, addMemory: () => new Promise(() => {}) });
  void interview.answer(ANSWERS[0]);
  interview.end();

  const reopened = open(disk);
  reopened.end();
  await reopened.resume();
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
  assert.deepEqual([reopened.get().question, reopened.get().items, reopened.get().saving], [null, [], false]);
  assert.equal(disk.written().includes(ANSWERS[0]), false);
  assert.deepEqual((await launch(disk)).get().items, []);
});

test("skipping the interview while an answer is saved ends it at once and keeps the answer", async () => {
  const disk = computer();
  const slow = slowMemory(disk);
  const interview = await launch(disk, { isNew: true, addMemory: slow.addMemory });
  void interview.answer(ANSWERS[0]);
  interview.skipAll();
  assert.equal(interview.get().question, null);
  assert.match(lastLine(interview), /What can I help you with/);
  await slow.land();
  assert.equal(interview.get().question, null);
  assert.match(lastLine(interview), /What can I help you with/);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
  assert.deepEqual((await launch(disk)).get().items, []);
});

test("skipping the interview in one tab keeps the answer that another tab is saving", async () => {
  const disk = computer();
  const first = await launch(disk, { isNew: true, addMemory: () => new Promise(() => {}) });
  const second = await launch(disk);
  void first.answer(ANSWERS[0]);
  second.skipAll();

  const reopened = await launch(disk);
  assert.equal(reopened.get().question, null);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an interview that ended in one tab asks nothing more in another", async () => {
  const goOn = {
    "the answer lands": (_asking, slow) => slow.land(),
    "the user skips the question": (asking) => asking.skipQuestion(),
    "the user starts over": (asking) => asking.clear(),
    "the user answers": (asking) => asking.answer("What is on today?"),
  };
  for (const [name, step] of Object.entries(goOn)) {
    const disk = computer();
    const slow = slowMemory(disk);
    const saving = await launch(disk, { isNew: true, addMemory: slow.addMemory });
    const other = await launch(disk);
    void saving.answer(ANSWERS[0]);
    const [ending, asking] = name === "the answer lands" ? [other, saving] : [saving, other];
    ending.skipAll();
    await step(asking, slow);
    assert.equal(asking.get().question, null, name);
    assert.match(lastLine(asking), /What can I help you with/, name);
    await slow.land();
    const facts = (await factsIn(disk)).map(([, , text]) => text);
    assert.ok(facts.every((text) => text === ANSWERS[0]), name);
    assert.equal((await launch(disk)).get().question, null, name);
  }
});

test("an answer on its way outlives whatever another tab does, and never holds that tab up once the interview ended", async () => {
  const steps = {
    "skips the question": (other) => other.skipQuestion(),
    "starts over": (other) => other.clear(),
    "sends a message": (other) => other.answer("What is on today?"),
    "skips the interview": (other) => other.skipAll(),
  };
  for (const ended of [true, false]) {
    for (const [name, step] of Object.entries(steps)) {
      const disk = computer();
      const never = { addMemory: () => new Promise(() => {}) };
      const taken = [];
      const other = await launch(disk, { isNew: true, ...never, onSaving: (answer) => taken.push(answer) });
      const saving = await launch(disk, never);
      void saving.answer(ANSWERS[0]);
      if (ended) saving.skipAll();
      void step(other);
      const about = `${name}, ended: ${ended}`;
      if (ended) assert.deepEqual([other.get().question, other.get().saving, taken], [null, false, []], about);

      await launch(disk);
      assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]], about);
    }
  }
});

test("an interview that was skipped while an answer was saved does not return when Skydocked closes before the answer lands", async () => {
  const disk = computer();
  const interview = await launch(disk, { isNew: true, addMemory: () => new Promise(() => {}) });
  void interview.answer(ANSWERS[0]);
  interview.skipAll();

  const reopened = await launch(disk);
  assert.deepEqual([reopened.get().question, reopened.get().items], [null, []]);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
});

test("an answer that is refused after the interview ended is given back, and its question does not return", async () => {
  const disk = computer();
  const refused = [];
  let refuse;
  const addMemory = () => new Promise((_save, fail) => {
    refuse = () => fail(new Error("agentd is not running"));
  });
  const interview = await launch(disk, { isNew: true, addMemory, onRefused: (answer) => refused.push(answer) });
  void interview.answer(ANSWERS[0]);
  await new Promise(setImmediate);
  interview.end();
  refuse();
  await new Promise(setImmediate);
  assert.deepEqual([refused, interview.get().question, interview.get().saving], [[ANSWERS[0]], null, false]);
  assert.equal((await launch(disk)).get().question, null);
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

const openMemories = (storage) =>
  createSampleMemories([], openDocument({ storage: () => storage, key: "memories", version: 1, parse: parseMemories, onTrouble() {} }));

test("the browser keeps its memory after a reload", async () => {
  const { storage } = computer();
  const reload = () => openMemories(storage);
  const first = reload();
  const { id } = await first.addMemory({ text: "Ada", category: "user_profile" });
  await first.addMemory({ text: "Early", category: "behavior", subject: "Hours" });
  await first.deleteMemory(id);
  await reload().addMemory({ text: "Late", category: "behavior" });
  assert.deepEqual((await reload().listMemories("")).map(({ text, subject }) => [text, subject]), [["Late", null], ["Early", "Hours"]]);
});

test("two tabs keep the facts of each other", async () => {
  const { storage } = computer();
  const [first, second] = [openMemories(storage), openMemories(storage)];
  await first.addMemory({ text: "Ada", category: "user_profile" });
  await second.addMemory({ text: "Early", category: "behavior" });
  const kept = await first.listMemories("");
  assert.deepEqual(kept.map(({ text }) => text), ["Early", "Ada"]);
  assert.notEqual(kept[0].id, kept[1].id);
});

test("a new fact never takes the number of a deleted one, which another tab can still show", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { storage } = computer();
  const [first, second] = [openMemories(storage), openMemories(storage)];
  const shown = await second.addMemory({ text: "Ada", category: "user_profile" });
  await first.deleteMemory(shown.id);
  await first.addMemory({ text: "Early", category: "behavior" });
  await second.deleteMemory(shown.id);
  assert.deepEqual((await first.listMemories("")).map(({ text }) => text), ["Early"]);
});

test("a browser that refuses to save leaves the question open", async () => {
  const { storage } = computer();
  const full = { ...storage, setItem() { throw new Error("full"); } };
  const refused = [];
  const interview = await launch({ storage, memory: openMemories(full) }, { isNew: true, onRefused: (_answer, error) => refused.push(error.message) });
  await interview.answer(ANSWERS[0]);
  assert.match(refused.join(), /did not save/);
  assert.equal(interview.get().question, 0);
  assert.deepEqual(await openMemories(full).listMemories(""), []);
});

test("an answer that the browser cannot note is given back and does not reach the memory", async () => {
  const disk = computer();
  let full = true;
  const storage = { ...disk.storage, setItem(key, text) { if (full) throw new Error("full"); disk.storage.setItem(key, text); } };
  const refused = [];
  const interview = await launch({ ...disk, storage }, { isNew: true, onRefused: (answer) => refused.push(answer) });
  await interview.answer(ANSWERS[0]);
  assert.deepEqual([refused, interview.get().question, await factsIn(disk)], [[ANSWERS[0]], 0, []]);
  full = false;
  await interview.answer(ANSWERS[0]);
  assert.equal(interview.get().question, 1);
  assert.deepEqual(await factsIn(disk), [["user_profile", "Name", ANSWERS[0]]]);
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

test("a Skydocked that was used before is not interviewed", async () => {
  const interview = await launch(computer());
  assert.equal(interview.get().question, null);
  assert.deepEqual(interview.get().items, []);
});
