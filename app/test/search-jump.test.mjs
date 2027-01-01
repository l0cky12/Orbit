import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { MESSAGE_LIMIT, findMessages } = await load("/src/components/dialogs/palette-jump.ts");

const says = (id, md) => ({ id, kind: "text", from: "bot", md });
const ready = (...items) => ({ phase: "ready", items });
const world = (conversations) => ({ bots: Object.keys(conversations).map((id) => ({ id, name: id })), conversations });
const idsOf = ({ shown }) => shown.map(({ item }) => item.id);
const many = (count) => ready(...Array.from({ length: count }, (_, i) => says(`m${i}`, `tide ${i}`)));
const snippet = (md, query) => findMessages(query, world({ pip: ready(says("p1", md)) })).shown[0].parts;

test("messages come in the order of the Bots, oldest first in each", () => {
  const found = findMessages("TIDE", world({
    pip: ready(says("p1", "High tide"), says("p2", "Lunch"), says("p3", "Low tide")),
    juno: ready(says("j1", "tide tables")),
  }));
  assert.deepEqual(idsOf(found), ["p1", "p3", "j1"]);
  assert.deepEqual(found.shown.map(({ bot }) => bot.id), ["pip", "pip", "juno"]);
  assert.equal(found.total, 3);
});

test("a long list stops at the limit and still counts every match", () => {
  const found = findMessages("tide", world({ pip: many(MESSAGE_LIMIT + 5), juno: many(3) }));
  assert.deepEqual(idsOf(found), Array.from({ length: MESSAGE_LIMIT }, (_, i) => `m${i}`));
  assert.equal(found.total, MESSAGE_LIMIT + 8);
});

test("exactly as many matches as the limit are all shown", () => {
  const { shown, total } = findMessages("tide", world({ pip: many(MESSAGE_LIMIT) }));
  assert.equal(shown.length, MESSAGE_LIMIT);
  assert.equal(total, MESSAGE_LIMIT);
});

test("only text messages of loaded chats are searched", () => {
  const found = findMessages("tide", world({
    pip: { phase: "loading" },
    juno: ready({ id: "t1", kind: "tool", title: "tide" }, says("j1", "**tide**")),
  }));
  assert.deepEqual(idsOf(found), ["j1"]);
});

test("every match in a snippet is a part of its own, with its own letter case", () => {
  assert.deepEqual(snippet("Tide by tide", "TIDE"), ["", "Tide", " by ", "tide", ""]);
});

test("a query is matched as it was typed, not as a pattern", () => {
  assert.deepEqual(snippet("It costs $3 (a.b)", "(a.b)"), ["It costs $3 ", "(a.b)", ""]);
});

test("a late match is brought to the front, on one line", () => {
  const [before, match, after] = snippet(`${"x".repeat(200)}\n\nhigh tide today`, "tide");
  assert.match(before, /^…x+ high $/);
  assert.ok(before.length < 40);
  assert.equal(match, "tide");
  assert.equal(after, " today");
});

test("a snippet keeps whole characters at both edges of the highlighted context", () => {
  const before = "🌊" + "x".repeat(23);
  const after = "y".repeat(65) + "🌎";
  assert.deepEqual(snippet(`start ${before}Tide${after} end`, "tide"), ["…" + before, "Tide", after]);
});

test("spaces and line breaks of any length match each other", () => {
  assert.deepEqual(snippet("A high\ntide", "high  tide"), ["A ", "high tide", ""]);
});

test("a long query is still marked whole", () => {
  const query = "tide ".repeat(40).trim();
  assert.deepEqual(snippet(`start ${query} end`, query), ["start ", query, " end"]);
});

test("search reads edited text and keeps the original item and bot references", () => {
  const edited = says("p1", "Early tide");
  const next = says("p2", "Second tide");
  const data = world({ pip: ready(edited, next) });
  assert.equal(findMessages("tide", data).shown[0].item, edited);
  edited.md = "Low water";
  const { shown, total } = findMessages("tide", data);
  assert.equal(total, 1);
  assert.equal(shown[0].item, next);
  assert.equal(shown[0].bot, data.bots[0]);
});

test("search collapses repeated spaces, tabs and Unicode whitespace before highlighting", () => {
  const data = world({ pip: ready(
    says("p1", "Report: **High**  tide"),
    says("p2", "Report: **High**\t\u00a0\u2028tide"),
    says("p3", "Report: **High** tide"),
  ) });
  const { shown, total } = findMessages("high tide", data);
  assert.equal(total, 3);
  assert.deepEqual(shown.map(({ parts }) => parts),
    Array.from({ length: 3 }, () => ["Report: ", "High tide", ""]));
});

test("snippet truncation never splits a Unicode character around the match", () => {
  for (const character of ["🌊", "𠀀", "𝄞"]) {
    for (let offset = -2; offset <= 2; offset++) {
      const left = "x".repeat(23 + offset);
      const right = "y".repeat(65 - offset);
      const parts = snippet(`start ${character}${left}Tide${right}${character} end`, "tide");
      assert.equal(parts[1], "Tide");
      assert.ok(parts.every(part => part.isWellFormed()), JSON.stringify(parts));
    }
  }
});
