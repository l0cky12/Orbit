import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createMemories } = await load("/src/core/memories/store.ts");
const { createSampleMemories, sampleMemories } = await load("/src/core/memories/sample.ts");

const troubleOf = (error) => error.message;
const sample = () => createMemories(createSampleMemories(sampleMemories), troubleOf);
const factsOf = (memories) => memories.get().found.map(({ text }) => text);

test("a search finds facts by their text and by what they are about", async () => {
  const memories = sample();
  await memories.search("sample beta");
  assert.deepEqual(factsOf(memories), ["The beta opens in September"]);
  await memories.search("no such fact");
  assert.deepEqual(factsOf(memories), []);
});

test("the same fact is kept once, also with other capitals and spaces", async () => {
  const memories = sample();
  await memories.search("");
  const before = memories.get().found.length;
  await memories.add({ text: "Likes  tea", category: "world" });
  await memories.add({ text: "likes tea", category: "user_profile" });
  assert.equal(memories.get().found.length, before + 1);
  assert.equal(memories.get().found[0].category, "user_profile");
  await memories.add({ text: "likes tea", category: "world", subject: "Sample team" });
  assert.equal(memories.get().found.length, before + 2);
});

test("a deleted fact leaves the results of the search that is open", async () => {
  const memories = sample();
  await memories.search("beta");
  await memories.remove(memories.get().found[0].id);
  assert.deepEqual(factsOf(memories), []);
  assert.equal(memories.get().query, "beta");
});

test("a slow answer to an earlier search does not replace a later one", async () => {
  const answers = [];
  const memories = createMemories({ listMemories: (query) => new Promise((resolve) => answers.push(() => resolve([{ text: query }]))) }, troubleOf);
  const first = memories.search("a");
  const second = memories.search("ab");
  answers[1]();
  await second;
  answers[0]();
  await first;
  assert.deepEqual(factsOf(memories), ["ab"]);
});

test("a failed search says why and keeps the facts, and a refused fact reaches the caller", async () => {
  let isDown = false;
  const service = {
    listMemories: async () => {
      if (isDown) throw new Error("agentd is not running");
      return [{ text: "a fact" }];
    },
    addMemory: () => Promise.reject(new Error("this looks like it contains a password")),
  };
  const memories = createMemories(service, troubleOf);
  await memories.search("");
  isDown = true;
  await memories.search("x");
  assert.equal(memories.get().trouble, "agentd is not running");
  assert.deepEqual(factsOf(memories), ["a fact"]);
  isDown = false;
  await memories.search("");
  assert.equal(memories.get().trouble, null);
  await assert.rejects(memories.add({ text: "x", category: "world" }), /a password/);
});
