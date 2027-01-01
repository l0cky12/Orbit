import assert from "node:assert/strict";
import { test } from "node:test";
import { addRule, editRule, instructionsOf, removeRule, roomFor, rulesOf } from "../src/core/rules.ts";

const texts = (rules) => rules.map(({ text }) => text);

test("instructions written elsewhere come back unchanged", () => {
  const written = "# Tone\n\nBe brief.\n  - Skip greetings.\n\n\n# Work\nAsk first.";
  assert.deepEqual(texts(rulesOf(written)), ["# Tone", "Be brief.", "  - Skip greetings.", "# Work", "Ask first."]);
  assert.equal(instructionsOf(rulesOf(written)), written);
  assert.deepEqual(rulesOf(""), []);
});

test("a change to one rule leaves the blank lines around the others", () => {
  const rules = rulesOf("One\n\nTwo\n\nThree");
  assert.equal(instructionsOf(editRule(rules, 1, "Second")), "One\n\nSecond\n\nThree");
});

test("a line break splits a rule in place and keeps every id unique", () => {
  const split = editRule(rulesOf("One\nTwo"), 0, "O\nne");
  assert.deepEqual(texts(split), ["O", "ne", "Two"]);
  assert.equal(new Set(split.map(({ id }) => id)).size, 3);
  assert.deepEqual(texts(editRule(rulesOf("One"), 0, "One\n")), ["One", ""]);
});

test("pasted text with blank lines keeps them out of the list and in the text", () => {
  const pasted = editRule(addRule([]), 0, "One\n\nTwo\r\nThree");
  assert.deepEqual(texts(pasted), ["One", "Two", "Three"]);
  assert.equal(instructionsOf(pasted), "One\n\nTwo\nThree");
});

test("an empty rule is never saved", () => {
  assert.equal(instructionsOf(addRule(rulesOf("One"))), "One");
  assert.equal(instructionsOf(editRule(rulesOf("One\nTwo"), 1, "  ")), "One");
});

test("blank lines stay when the rule below them is emptied, split at its start or removed", () => {
  const rules = rulesOf("# A\n\n# B\nC");
  assert.equal(instructionsOf(editRule(rules, 1, "\n# B")), "# A\n\n# B\nC");
  assert.equal(instructionsOf(editRule(rules, 1, "")), "# A\n\nC");
  assert.equal(instructionsOf(removeRule(rules, 1)), "# A\n\nC");
  assert.equal(instructionsOf(removeRule(rulesOf("A\n\nB\n\nC"), 1)), "A\n\nC");
});

test("a rule filled to its room lands exactly on the limit", () => {
  const rules = addRule(rulesOf("a".repeat(3990)));
  const room = roomFor(rules, rules[1].id, 4000);
  assert.equal(instructionsOf(editRule(rules, rules[1].id, "b".repeat(room))).length, 4000);
  assert.equal(roomFor(addRule(rulesOf("a".repeat(3999))), 1, 4000), 0);
});
