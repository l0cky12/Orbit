import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createMemories, doneIn, troubleIn } = await load("/src/core/memories/store.ts");
const { createSampleMemories, sampleMemories } = await load("/src/core/memories/sample.ts");
const { duplicateGroups } = await load("/src/core/memories/duplicates.ts");
const { countEntries, exportMemories, previewImport, readMemoryFile } = await load("/src/core/memories/transfer.ts");
const { endOf, limitsOf, NO_TRACE, ownerOf, sourceText } = await load("/src/core/memories/trace.ts");
const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { announcement, undoneText } = await load("/src/core/text.ts");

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
  const memories = createMemories({ listMemories: (query) => new Promise((resolve) => answers.push(() => resolve([{ text: query }]))), traceMemories: async () => null }, troubleOf);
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
    // The facts matter more than where they come from.
    traceMemories: () => Promise.reject(new Error("no sources")),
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

const memory = (id, text, extra = {}) => ({
  id,
  text,
  category: "world",
  subject: null,
  scope: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: `2026-01-0${id}T00:00:00.000Z`,
  ...extra,
});
const exported = (memories) => JSON.stringify({ format: "skydocked-memories", version: 1, memories });
const idsOf = (groups) => groups.map((group) => group.map(({ id }) => id));

test("a bulk delete tries every fact and says how many went and why the others did not", async () => {
  const saved = [memory(1, "a"), memory(2, "b"), memory(3, "c")];
  let searches = 0;
  const service = {
    listMemories: async () => (searches++, saved),
    deleteMemory: async (id) => {
      if (id === 2) throw new Error("agentd is not running");
    },
  };
  const memories = createMemories(service, troubleOf);
  const outcome = await memories.removeMany(saved);
  assert.equal(outcome.done, 2);
  assert.deepEqual(outcome.failed, [{ fact: saved[1], trouble: "agentd is not running" }]);
  assert.equal(doneIn(outcome, "Deleted"), "Deleted 2 facts");
  assert.equal(troubleIn(outcome, "Deleted"), 'Deleted 2 of 3 facts. Not deleted: "b": agentd is not running');
  assert.equal(troubleIn({ done: 1, failed: [] }, "Deleted"), null);
  assert.equal(searches, 1);
});

test("deleting several facts at once leaves only the others in the open search", async () => {
  const memories = sample();
  await memories.search("");
  const [first, second, third] = memories.get().found;
  assert.deepEqual(await memories.removeMany([first, second]), { done: 2, failed: [] });
  assert.deepEqual(factsOf(memories), [third.text]);
});

test("adding several facts keeps going after one is refused", async () => {
  const added = [];
  const service = {
    listMemories: async () => [],
    addMemory: async (fact) => {
      if (fact.text.includes("password")) throw new Error("this looks like it contains a password");
      added.push(fact.text);
    },
  };
  const outcome = await createMemories(service, troubleOf).addMany([
    { text: "Likes tea", category: "world" },
    { text: "The password is hunter2", category: "world" },
    { text: "Standup is at ten", category: "workstream" },
  ]);
  assert.deepEqual(added, ["Likes tea", "Standup is at ten"]);
  assert.equal(troubleIn(outcome, "Imported"), 'Imported 2 of 3 facts. Not imported: "The password is hunter2": this looks like it contains a password');
});

test("near-duplicates match on folded text or contained words, only about the same subject", () => {
  const facts = [
    memory(1, "Prefers short answers with the result first"),
    memory(2, "prefers   SHORT answers, with the result first!"),
    memory(3, "Prefers short answers, result first"),
    memory(4, "Prefers long answers with the result first"),
    memory(5, "Works in Berlin"),
    memory(6, "works in berlin", { subject: "Sample team" }),
    memory(7, "Works in Berlin.", { subject: "sample  team" }),
    memory(8, "Likes tea"),
  ];
  assert.deepEqual(idsOf(duplicateGroups(facts)), [
    [3, 2, 1],
    [7, 6],
  ]);
  assert.deepEqual(duplicateGroups([memory(1, "Likes tea"), memory(2, "Likes coffee")]), []);
});

test("a fact that matches two groups joins them into one", () => {
  const facts = [memory(1, "the beta opens in early september"), memory(2, "the beta opens in september again"), memory(3, "the beta opens in september")];
  assert.deepEqual(idsOf(duplicateGroups(facts)), [[3, 2, 1]]);
});

test("an export holds the text, category, subject and dates of each fact", () => {
  const now = new Date(2026, 11, 25, 9, 30, 5);
  const file = exportMemories([memory(1, "Standup is at ten", { subject: "Sample team", scope: "pip" })], now);
  assert.equal(file.name, "skydocked-memories-2026-12-25-093005.json");
  assert.equal(file.type, "application/json");
  assert.deepEqual(JSON.parse(file.text), {
    format: "skydocked-memories",
    version: 1,
    exportedAt: now.toISOString(),
    memories: [{ text: "Standup is at ten", category: "world", subject: "Sample team", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
  });
});

test("an exported file reads back as new facts, and as duplicates next to the facts it came from", () => {
  const saved = [memory(1, "Likes tea", { subject: "Sample team" }), memory(2, "Standup is at ten", { category: "workstream" })];
  const { text } = exportMemories(saved, new Date());
  const fresh = previewImport(text, []);
  assert.deepEqual(fresh.entries, [
    { state: "new", fact: { text: "Likes tea", category: "world", subject: "Sample team" } },
    { state: "new", fact: { text: "Standup is at ten", category: "workstream" } },
  ]);
  assert.deepEqual(countEntries(previewImport(text, saved).entries), { new: 0, duplicate: 2, invalid: 0 });
});

test("a file that is not a memory export is refused as a whole", () => {
  const tooMany = Array.from({ length: 1001 }, (_, index) => ({ text: `fact ${index}`, category: "world" }));
  const refusals = [
    ["{", /not complete JSON/],
    [JSON.stringify([]), /not a memory export/],
    [JSON.stringify({ format: "skydocked-backup", version: 1, memories: [] }), /not a memory export/],
    [JSON.stringify({ format: "skydocked-memories", version: 2, memories: [] }), /has version 2. This Skydocked reads only version 1/],
    [JSON.stringify({ format: "skydocked-memories", memories: [] }), /an unknown version/],
    [JSON.stringify({ format: "skydocked-memories", version: 1, memories: {} }), /no list of facts/],
    [exported([]), /has no facts/],
    [exported(tooMany), /more than 1000 facts/],
  ];
  for (const [content, reason] of refusals) {
    const read = previewImport(content, []);
    assert.equal(read.ok, false, content.slice(0, 60));
    assert.match(read.reason, reason);
  }
});

test("the preview counts new, duplicate and invalid entries", () => {
  const saved = [memory(1, "Works in the Europe/Berlin time zone", { category: "user_profile" })];
  const read = previewImport(
    exported([
      { text: "works in the europe berlin time zone", category: "user_profile" },
      { text: "  Likes   tea ", category: "world", subject: " Sample team ", createdAt: "ignored" },
      { text: "likes tea!", category: "behavior", subject: "sample team" },
      { text: "   ", category: "world" },
      { text: "Reads at night", category: "mood" },
      { text: "Reads at night", category: "world", subject: 4 },
      "Reads at night",
      { text: "a".repeat(501), category: "world" },
      { text: "Reads at night", category: "behavior", subject: null },
    ]),
    saved,
  );
  assert.equal(read.ok, true);
  assert.deepEqual(countEntries(read.entries), { new: 2, duplicate: 2, invalid: 5 });
  assert.deepEqual(read.entries[0], {
    state: "duplicate",
    fact: { text: "works in the europe berlin time zone", category: "user_profile" },
    like: "Works in the Europe/Berlin time zone",
  });
  assert.deepEqual(read.entries[1], { state: "new", fact: { text: "Likes tea", category: "world", subject: "Sample team" } });
  assert.equal(read.entries[2].like, "Likes tea");
  assert.deepEqual(
    read.entries.filter(({ state }) => state === "invalid").map(({ position, reason }) => `${position} ${reason}`),
    [
      "4 has no text",
      "5 has a category that is not one of user_profile, world, behavior, workstream",
      "6 has a subject that is not text",
      "7 is not a fact",
      "8 has text longer than 500 characters",
    ],
  );
  assert.deepEqual(read.entries[8], { state: "new", fact: { text: "Reads at night", category: "behavior" } });
});

test("a memory export that Orbit made can be read back", async () => {
  const facts = exported([{ text: "Likes tea", category: "world" }]);
  const read = (text) => readMemoryFile(new Blob([text]), []);
  const expected = await read(facts);
  assert.equal(expected.ok, true);
  assert.deepEqual(await read(facts.replace("skydocked-memories", "orbit-memories")), expected);
});

test("a file that is too large or not text is refused before it is read as JSON", async () => {
  const blob = (bytes, size = bytes.length) => ({ size, arrayBuffer: async () => new Uint8Array(bytes).buffer });
  assert.match((await readMemoryFile(blob([], 1024 * 1024 + 1), [])).reason, /larger than 1 MB/);
  assert.match((await readMemoryFile(blob([0xff, 0xfe, 0x7b]), [])).reason, /could not be read as text/);
  const read = await readMemoryFile(new Blob([exported([{ text: "Likes tea", category: "world" }])]), []);
  assert.deepEqual(countEntries(read.entries), { new: 1, duplicate: 0, invalid: 0 });
});

test("a fact that adds a negation, or has no words, is never a near-duplicate", () => {
  const facts = [memory(1, "Is vegetarian"), memory(2, "Is not vegetarian"), memory(3, "Doesn't like tea at all"), memory(4, "Does like tea at all"), memory(5, "🙂"), memory(6, "👍")];
  assert.deepEqual(duplicateGroups(facts), []);
});

test("a group lists a fact every Bot reads first, so the default keeps it", () => {
  const facts = [memory(1, "Prefers short answers"), memory(2, "prefers short answers!", { scope: "pip" }), memory(3, "Prefers short answers.", { scope: "pip" })];
  assert.deepEqual(idsOf(duplicateGroups(facts)), [[1, 3, 2]]);
});

test("an import skips only a fact that is the same after folding, so a reworded fact is offered", () => {
  const saved = [memory(1, "Is available on Fridays"), memory(2, "Prefers short answers with the result first")];
  const read = previewImport(
    exported([
      { text: "Is not available on Fridays", category: "world" },
      { text: "Prefers short answers, result first", category: "world" },
      { text: "is available on fridays.", category: "world" },
      { text: "🙂", category: "world" },
      { text: "👍", category: "world" },
    ]),
    saved,
  );
  assert.deepEqual(read.entries.map(({ state }) => state), ["new", "new", "duplicate", "new", "new"]);
});

test("a bulk result names three failures and counts the rest", () => {
  const failed = ["a", "b", "c", "d", "e"].map((text) => ({ fact: { text }, trouble: "memory is full" }));
  assert.equal(
    troubleIn({ done: 1, failed }, "Imported"),
    'Imported 1 of 6 facts. Not imported: "a": memory is full; "b": memory is full; "c": memory is full; 2 more',
  );
});

const facts = (count, text) => Array.from({ length: count }, (_, i) => memory(i, `${i} ${text}`));
const exportedAt = new Date("2026-01-02T00:00:00.000Z");

for (const [count, text] of [[1001, "記憶"], [1002, "x"], [800, "界".repeat(490)], [900, "話".repeat(450)]]) {
  test(`memory downloads preserve ${count} facts of ${Buffer.byteLength(text)} bytes each across parts`, async () => {
    const rows = facts(count, text);
    const file = exportMemories(rows, exportedAt);
    assert.match(file.warning, rows.length > 1000 ? /1000 facts/ : /1 MiB/);
    assert.equal((await readMemoryFile(new Blob([file.text]), [])).ok, false);
    const saved = [];
    for (const part of file.parts) {
      assert.equal(part.warning, undefined);
      const read = await readMemoryFile(new Blob([part.text]), saved);
      assert.equal(read.ok, true);
      assert.ok(read.entries.every(({ state }) => state === "new"));
      saved.push(...read.entries.map(({ fact }) => fact));
    }
    assert.deepEqual(saved.map(({ text }) => text), rows.map(({ text }) => text));
  });
}

test("exactly 1000 short facts fit a single download", async () => {
  const exact = exportMemories(facts(1000, "記憶"), exportedAt);
  assert.equal(exact.warning, undefined);
  assert.equal((await readMemoryFile(new Blob([exact.text]), [])).entries.length, 1000);
});

const names = (id) => ({ pip: "Pip" })[id] ?? null;
const AT = "2026-06-01T12:00:00.000Z";

test("facts show without sources when agentd is too old to have them", async () => {
  const memories = createMemories({ listMemories: async () => [{ text: "a fact" }], traceMemories: async () => null }, troubleOf);
  await memories.search("");
  assert.deepEqual([memories.get().trace, memories.get().trouble], [NO_TRACE, null]);
});

test("a source names the Bot, the place and the day, and says when the chat is gone", () => {
  const source = { memoryId: 1, savedBy: "pip", createdAt: AT, saidAt: "2026-05-01T12:00:00.000Z", kind: "said", open: { kind: "chat", botId: "pip", itemId: "t1" } };
  assert.deepEqual(sourceText(source, names), { label: "Pip, from your chat", note: "May 1, 2026" });
  assert.deepEqual(sourceText({ ...source, open: undefined }, () => null), { label: "A deleted Bot, from your chat", note: "May 1, 2026 · The chat is no longer available" });
  assert.equal(sourceText({ ...source, kind: "web", place: "https://www.harbor.example/hours?x=1" }, names).label, "Pip, from harbor.example");
  assert.equal(sourceText({ ...source, kind: "file", place: "plans/podcast.md" }, names).label, "Pip, from podcast.md");
  assert.equal(sourceText({ ...source, kind: "message", place: "orbit-gmail" }, names).label, "Pip, from an email, message or app");
  assert.equal(sourceText({ ...source, open: { kind: "room", roomId: "r" } }, names).label, "Pip, from a room");
  assert.deepEqual(sourceText({ ...source, open: undefined, from: "routine" }, names), { label: "Pip, from a routine", note: "May 1, 2026" });
  assert.equal(sourceText({ memoryId: 1, savedBy: null, createdAt: AT, typed: true }, names).label, "Added by you");
  assert.equal(ownerOf([{ savedBy: null }, { savedBy: "pip" }]), "pip");
});

test("a fact says when it holds, and an earlier one says what replaced it", () => {
  assert.deepEqual(limitsOf({ applies: "research", endsOn: "2026-06-05", kind: "guess" }), ["Only for research", "Until Jun 5, 2026", "A Bot’s guess"]);
  assert.deepEqual(limitsOf({ kind: "said" }), []);
  assert.deepEqual(limitsOf({ kind: "message" }), ["From an email, message or app"]);
  assert.equal(endOf({ replacedAt: AT, replacedBy: 2 }, [{ id: 2, text: "Works until 3" }]), "Replaced by “Works until 3” on Jun 1, 2026");
  assert.equal(endOf({ endsOn: "2026-06-05" }, []), "Ended on Jun 5, 2026");
});

test("an export leaves out sources and earlier facts", () => {
  const [{ text }] = exportMemories([{ ...sampleMemories[0], kind: "said", saidAt: AT, disagreesWith: 2 }], new Date(AT)).files ?? [exportMemories([{ ...sampleMemories[0], kind: "said", saidAt: AT, disagreesWith: 2 }], new Date(AT))];
  assert.deepEqual(Object.keys(JSON.parse(text).memories[0]).sort(), ["category", "createdAt", "subject", "text", "updatedAt"]);
});

test("the chat says which fact a Bot shared and what it replaced, only for a call that shared one", () => {
  const event = (seq, kind, more) => ({ seq, kind, at: AT, turnId: "t", ...more });
  const run = (tool, input, output, status = "ok") => addEvents(emptyChat, [
    event(1, "turn_started", { text: "hi" }), event(2, "tool_call", { callId: "c", tool, input, access: "needs_approval", policyReason: "Your sharing rules allow this fact" }),
    event(3, "tool_started", { callId: "c" }), event(4, "tool_result", { callId: "c", status, output }),
  ]).items.find(({ kind }) => kind === "tool");
  const said = "Shared with all your Bots: Works until 3\nIt replaces: Works until 5";
  const item = run("memory_write", { fact: "Works until 3", share: true }, said);
  assert.deepEqual(item.shared, { callId: "c", text: "Works until 3", replaced: "Works until 5" });
  assert.equal(announcement(item), "Shared with all your Bots: Works until 3. It replaces: Works until 5");
  // Another tool can answer with the same words.
  assert.equal(run("read_file", { path: "x" }, said).shared, undefined);
  assert.equal(run("memory_write", { fact: "x", share: true }, "Not shared, because it is a guess.", "error").shared, undefined);
});

test("Undo says when a fact stays shared", () => {
  assert.match(undoneText("bot-pip"), /Only this Bot/);
  assert.match(undoneText(null), /still share/);
});
