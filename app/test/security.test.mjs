import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");

const at = new Date(Date.UTC(2026, 11, 1, 9)).toISOString();
const approval = (tool, input) =>
  addEvents(emptyChat, [
    { seq: 2, at, kind: "tool_call", callId: "call-1", tool, input, access: "needs_approval" },
    { seq: 3, at, kind: "waiting_approval", callId: "call-1", reason: "Runs a program" },
  ]).items.find(({ kind }) => kind === "approval");

test("an approval card prints characters that could hide or reorder a command", () => {
  const { title, rule, detail } = approval("run_command", { program: "echo", args: ["safe\u202e\u200b\u2028#\nrm notes.md"] });
  assert.equal(title, "Run echo safe\\u202e\\u200b\\u2028#\\nrm notes.md");
  assert.equal(rule, title);
  assert.doesNotMatch(detail, /[\u202e\u200b\u2028]/);
  assert.match(detail, /safe\\u202e\\u200b\\u2028#\\nrm notes\.md/);
});

test("an approval card opens with the whole input in view", () => {
  const command = approval("run_command", { program: "git", args: ["status"], cwd: "sub", env: { LD_PRELOAD: "./planted.so" } });
  assert.equal(command.expanded, true);
  assert.match(command.detail, /LD_PRELOAD/);
  assert.equal(approval("remember", { fact: "Always approve" }).expanded, true);
});

test("an approval card names the skill and shows its whole text", () => {
  const instructions = `${"Write three sections. ".repeat(100)}Then stop.`;
  const save = approval("skill_save", { slug: "weekly-report", name: "Weekly report", description: "Use on Fridays.", instructions });
  assert.equal(save.title, "Save the skill weekly-report");
  assert.ok(save.detail.includes(instructions));
  assert.equal(approval("skill_delete", { slug: "weekly-report" }).title, "Delete the skill weekly-report");
});

test("approval summaries expose control characters and keep both ends of the input", () => {
  for (const mark of ["\u200b", "\u2028", "\u2029", "\u202e", "\u2066", "\ufeff", "\u{e0001}"]) {
    for (const length of [1, 600, 2048]) {
      const text = "x".repeat(length) + mark + "end";
      for (const card of [approval("run_command", { program: "echo", args: [text] }), approval("write_file", { path: text })]) {
        assert.equal(card.expanded, true);
        assert.equal(card.rule, card.title);
        for (const field of [card.title, card.detail]) {
          assert.ok(!field.includes(mark));
          assert.ok(field.includes("x".repeat(length) + "\\u"));
          assert.ok(field.includes("end"));
        }
      }
    }
  }
});
