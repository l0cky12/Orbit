import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { slashAt, withPicked } = await load("/src/components/chat/slash.ts");
const { withSkill } = await load("/src/core/skills/pick.ts");

const queryAt = (text, caret = text.length) => slashAt(text, caret, null)?.query;

test("a slash starts a command at the start of the message or after a space or a line break", () => {
  assert.equal(queryAt("/"), "");
  assert.equal(queryAt("/meet"), "meet");
  assert.equal(queryAt("please /meet"), "meet");
  assert.equal(queryAt("first line\n/meet"), "meet");
});

test("a path, a link, a finished word and plain text are not commands", () => {
  for (const text of ["", "hello", "and/or", "https://", "/home/liam", "//", "/meet now", "/ "]) assert.equal(queryAt(text), undefined, text);
});

test("the caret has to be in the command", () => {
  assert.equal(queryAt("/meeting", 0), undefined);
  assert.equal(queryAt("/meet and more", 14), undefined);
});

const pickAfter = (...steps) => withPicked(steps.reduce((last, [text, caret = text.length]) => slashAt(text, caret, last), null), "meeting-notes");

test("a pick replaces the whole command and names the skill like the skill picker", () => {
  assert.equal(pickAfter(["/meet"]), withSkill("", "meeting-notes"));
  assert.equal(pickAfter(["what shipped? /meet"]), withSkill("what shipped? ", "meeting-notes"));
  assert.equal(pickAfter(["/meet what shipped?", 5]), withSkill("what shipped?", "meeting-notes"));
  assert.equal(pickAfter(["Use the weekly-report skill: /meet"]), withSkill("", "meeting-notes"));
});

test("a pick with the caret inside the command leaves nothing of it", () => {
  assert.equal(pickAfter(["/meeting", 5]), withSkill("", "meeting-notes"));
  assert.equal(pickAfter(["/"], ["/meting"], ["/meeting", 4]), withSkill("", "meeting-notes"));
  assert.equal(slashAt("/meeting", 4, null).query, "meeting");
});

test("a slash typed right before a word keeps the word", () => {
  assert.equal(pickAfter(["/notes for today", 1]), withSkill("notes for today", "meeting-notes"));
  assert.equal(pickAfter(["/notes for today", 1], ["/meetnotes for today", 5]), withSkill("notes for today", "meeting-notes"));
  assert.equal(slashAt("/meetnotes", 5, slashAt("/notes", 1, null)).query, "meet");
});
