import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");

const { createIntroduction } = await load("/src/core/introduction.ts");
const { startersFor, TOPICS } = await load("/src/components/onboarding/topics.ts");

const WAITS = new Error("agentd is not running");

function computer() {
  const texts = new Map();
  const disk = { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
  const facts = [];
  const names = [];
  const refused = [];
  const launch = ({ addMemory = async ({ subject, text }) => void facts.push([subject, text]), nameBot = async (name) => void names.push(name) } = {}) => createIntroduction({
    storage: () => disk, memory: { addMemory }, nameBot, isWaiting: (error) => error === WAITS, onRefused: (error) => refused.push(error.message), onTrouble() {},
  });
  return { launch, facts, names, refused, saved: () => JSON.parse(texts.get("introduction")).value };
}

test("answers are kept while setup is open, and saved only after it closes", async () => {
  const { launch, facts, names, saved } = computer();
  launch().write({ name: "  Sam \n Lee ", botName: "Scout", topics: ["coding"] });
  const introduction = launch();
  assert.equal(introduction.get().botName, "Scout");
  await introduction.settle();
  assert.deepEqual([facts, names], [[], []]);
  introduction.write({ given: true });
  await introduction.settle();
  assert.deepEqual([facts, names], [[["Name", "Sam Lee"]], ["Scout"]]);
  assert.deepEqual(saved(), { topics: ["coding"], given: true });
  await launch().settle();
  assert.deepEqual([facts, names], [[["Name", "Sam Lee"]], ["Scout"]]);
});

test("an answer that agentd could not take yet is saved at the next launch", async () => {
  const { launch, facts, names, refused } = computer();
  const waits = () => Promise.reject(WAITS);
  const introduction = launch({ addMemory: waits, nameBot: waits });
  introduction.write({ name: "Sam", botName: "Scout", given: true });
  await introduction.settle();
  assert.deepEqual([facts, names, refused], [[], [], []]);
  await launch().settle();
  assert.deepEqual([facts, names], [[["Name", "Sam"]], ["Scout"]]);
});

test("a refused answer is told once and does not hold back the other one", async () => {
  const { launch, names, refused } = computer();
  const introduction = launch({ addMemory: () => Promise.reject(new Error("The memory is full")) });
  introduction.write({ name: "Sam", botName: "Scout", given: true });
  await introduction.settle();
  await launch().settle();
  assert.deepEqual([names, refused], [["Scout"], ["The memory is full"]]);
});

test("two calls at the same time save an answer once", async () => {
  const { launch, facts } = computer();
  const introduction = launch();
  introduction.write({ name: "Sam", given: true });
  await Promise.all([introduction.settle(), introduction.settle()]);
  assert.deepEqual(facts, [["Name", "Sam"]]);
});

test("blank answers save nothing", async () => {
  const { launch, facts, names } = computer();
  const introduction = launch();
  introduction.write({ name: "  ", passed: true, given: true });
  await introduction.settle();
  assert.deepEqual([facts, names], [[], []]);
});

test("the first ideas follow the picked topics, and an unknown topic changes nothing", () => {
  const labels = (picked) => startersFor(picked).map(({ label }) => label);
  assert.deepEqual(labels(["coding", "writing"]), ["Write an email", "Work on some code", "What can you do?"]);
  assert.deepEqual(labels(["gone"]), labels());
  assert.deepEqual(labels(), ["Plan my day", "Organize a project", "Make a checklist", "What can you do?"]);
  assert.equal(labels(TOPICS.map(({ id }) => id)).length, 5);
});
