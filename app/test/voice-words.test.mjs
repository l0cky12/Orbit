import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { correctWith, mergeWords, readWords, withWords } = await load("/src/core/voice/dictionary.ts");
const { createSampleWords, createSharedWords } = await load("/src/core/voice/shared-words.ts");
const { firstCleanup, parseCleanup, spokenText } = await load("/src/core/voice/cleanup.ts");
const { passagesOf } = await load("/src/core/voice/read-aloud.ts");

const troubleOf = (error) => error.message;

test("typed words are split at commas and lines, and a sentence is refused", () => {
  assert.deepEqual(readWords(" Zod,, Wi-Fi\nVan  der Berg , ,"), ["Zod", "Wi-Fi", "Van der Berg"]);
  assert.throws(() => readWords("x".repeat(61)), /longer than 60/);
});

test("a word that is added again takes its new spelling, and a full dictionary refuses more", () => {
  assert.deepEqual(withWords(["type script", "Zod"], ["TypeScript"]), ["TypeScript", "Zod"]);
  const full = Array.from({ length: 500 }, (_, at) => `word${at}`);
  assert.throws(() => withWords(full, ["one more"]), /up to 500/);
  assert.equal(withWords(full, ["WORD1"]).length, 500);
});

test("a personal spelling goes before a shared one", () => {
  assert.equal(correctWith(["GraphQL", "Graphql"], "we use graph ql"), "we use GraphQL");
  assert.equal(correctWith(["Graphql", "GraphQL"], "we use graph ql"), "we use Graphql", "the shared spelling still recognizes the split name");
});

test("a transcript takes the spelling of the dictionary", () => {
  const cases = [
    [["TypeScript"], "Type script, typescript and TYPESCRIPT.", "TypeScript, TypeScript and TypeScript."],
    [["Wi-Fi"], "the wifi and the wi fi", "the Wi-Fi and the Wi-Fi"],
    [["C#", "C"], "c# is not c", "C# is not C"],
    [["Node.js"], "node js or nodejs.", "Node.js or Node.js."],
    [["São Paulo"], "sa\u0303o paulo", "São Paulo"],
    [["東京"], "私は東京に住む", "私は東京に住む"],
    [["Ada"], "adapt the armada to ada's plan", "adapt the armada to Ada's plan"],
    [["a.b(c)*"], "a.b(c)* stays", "a.b(c)* stays"],
    [["$&"], "it costs $& more", "it costs $& more"],
    [[], "nothing changes", "nothing changes"],
  ];
  for (const [words, heard, written] of cases) assert.equal(correctWith(words, heard), written);
});

test("spellings that agentd saves as one word are one word here too", () => {
  for (const [one, other, count] of [["TypeScript", "type script", 1], ["Wi-Fi", "wifi", 1], ["ﬁle", "FILE", 1], ["C#", "C", 2], ["C++", "C", 2], ["José", "Jose", 2]]) {
    assert.equal(mergeWords([one], [other]).length, count, `${one} and ${other}`);
  }
});

test("a long name with many separators rejects a near match at once", () => {
  for (const separator of [".", "-", " ", ". "]) {
    const word = Array.from({ length: 20 }, () => "a").join(separator);
    const started = performance.now();
    assert.equal(correctWith([word], `${word}b`), `${word}b`);
    assert.ok(performance.now() - started < 100, `a name with "${separator}" took too long`);
  }
});

test("a slow list does not replace the list that came after a change", async () => {
  const lists = [];
  const shared = createSharedWords({ listDictionary: () => new Promise((resolve) => lists.push(resolve)), addDictionaryWords: async () => {} }, troubleOf);
  const first = shared.load();
  const added = shared.add(["Zod"]);
  await new Promise((resolve) => setImmediate(resolve));
  lists[1](["Zod"]);
  await added;
  lists[0]([]);
  await first;
  assert.deepEqual(shared.get().words, ["Zod"]);
});

test("a load that is overtaken ends with the newer list", async () => {
  const lists = [];
  const shared = createSharedWords({ listDictionary: () => new Promise((resolve) => lists.push(resolve)) }, troubleOf);
  const first = shared.load();
  void shared.load();
  lists[0]([]);
  setImmediate(() => lists[1](["Ada Lovelace"]));
  await first;
  assert.deepEqual(shared.get().words, ["Ada Lovelace"]);
});

test("a removed word stays away when the list cannot be read again and an older list arrives", async () => {
  const lists = [];
  const listDictionary = () => new Promise((resolve, reject) => lists.push({ resolve, reject }));
  const shared = createSharedWords({ listDictionary, removeDictionaryWord: async () => {} }, troubleOf);
  const first = shared.load();
  lists[0].resolve(["Skydocked", "Zod"]);
  await first;
  const older = shared.load();
  const removed = shared.remove("Skydocked");
  await new Promise((resolve) => setImmediate(resolve));
  lists[2].reject(new Error("agentd is stopped"));
  await removed;
  lists[1].resolve(["Skydocked", "Zod"]);
  await older;
  assert.deepEqual(shared.get(), { words: ["Zod"], trouble: "agentd is stopped" });
});

test("a list that cannot be read keeps the words that are known", async () => {
  const service = createSampleWords(["Skydocked"]);
  const shared = createSharedWords({ ...service, listDictionary: () => (shared.get().words.length ? Promise.reject(new Error("agentd is stopped")) : service.listDictionary()) }, troubleOf);
  await shared.load();
  await shared.load();
  assert.deepEqual(shared.get(), { words: ["Skydocked"], trouble: "agentd is stopped" });
});

test("cleanup is off at first and sends only text", () => {
  assert.equal(firstCleanup.on, false);
  const chatModel = { provider: "anthropic", model: "chat-model" };
  const sent = spokenText(firstCleanup, { transcript: "hello", draft: "Hi team,", words: ["Zod"], chatModel });
  assert.deepEqual(sent, { transcript: "hello", draft: "Hi team,", words: ["Zod"], cue: "scratch that", selection: chatModel });
});

test("a chosen cleanup model goes before the model of the chat, and empty instructions are the built-in ones", () => {
  const cleanup = { ...firstCleanup, instructions: "custom", custom: "  ", model: { provider: "openai", model: "small", name: "Small" } };
  const sent = spokenText(cleanup, { transcript: "hello", draft: "", words: [], chatModel: { provider: "anthropic", model: "chat-model" } });
  assert.deepEqual(sent.selection, { provider: "openai", model: "small" });
  assert.equal("instructions" in sent, false);
  assert.equal(spokenText({ ...cleanup, custom: " Be brief. " }, { transcript: "", draft: "", words: [] }).instructions, "Be brief.");
});

test("saved cleanup settings come back whole, and broken ones are refused", () => {
  const saved = { ...firstCleanup, on: true, model: { provider: "openai", model: "small", name: "Small" } };
  assert.deepEqual(parseCleanup(JSON.parse(JSON.stringify(saved))), saved);
  assert.throws(() => parseCleanup({ ...saved, on: "yes" }));
});

test("passages cover the whole text in order and stay short", () => {
  const text = `One. Two! ${"long ".repeat(120)}. ${"x".repeat(500)} The end.`;
  const passages = passagesOf(text);
  assert.equal(passages.map(({ start, end }) => text.slice(start, end)).join(""), text);
  for (const { start, end } of passages) assert.ok(end - start <= 240 && end > start);
  assert.deepEqual(passagesOf(" ... "), []);
});

test("a long text without spaces is not cut inside a character", () => {
  const text = `${"日".repeat(239)}👩🏽‍🚀${"本".repeat(300)}`;
  const parts = passagesOf(text).map(({ start, end }) => text.slice(start, end));
  assert.equal(parts.join(""), text);
  assert.ok(parts.some((part) => part.includes("👩🏽‍🚀")));
  assert.ok(parts.every((part) => part.isWellFormed()));
});

test("spoken links keep Read Aloud highlights aligned with the original reply", async () => {
  const { readingPassages } = await load("/src/core/voice/read-aloud.ts");
  const link = "https://example.org/" + "a".repeat(420);
  const text = `First, see ${link}. ${"Next, ".repeat(38)}see <${link}>. The end.`;
  const parts = readingPassages(text);
  assert.ok(parts.length > 1);
  assert.equal(parts.map(({ start, end }) => text.slice(start, end)).join(""), text);
  assert.equal(parts[0].text, "First, see link.");
  assert.equal(text.slice(parts[0].start, parts[0].end), `First, see ${link}. `);
  assert.ok(!parts.some((part) => part.text.includes("https")));
  assert.equal(parts.at(-1).end, text.length);
});
