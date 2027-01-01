import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { botDesign } = await load("/src/core/bot-design.ts");
const draft = ["````skydocked-bot", "Scout", "Finds mentions.", "Read the text.", "Do not post.", "````"];

test("a proposal contains only the proposed bot, never the surrounding test prompts", () => {
  const message = ["ready", ...draft, "try asking for a post"].join("\r\n");
  assert.deepEqual(botDesign(message), { name: "Scout", about: "Finds mentions.", instructions: "Read the text.\nDo not post." });
});

test("a proposal from an Orbit chat still opens", () => {
  assert.deepEqual(botDesign(draft.with(0, "````orbit-bot").join("\n")), botDesign(draft.join("\n")));
});

test("incomplete, empty or oversized designs stay ordinary messages", () => {
  for (const lines of [draft.slice(0, -1), draft.with(1, "a".repeat(41)), draft.with(2, "b".repeat(401)),
    draft.with(3, "c".repeat(4001)), draft.with(0, "````text"), ["````skydocked-bot", "A", "B", "", "````"], [...draft.slice(0, 4), "```sh", "npm test", "```"]]) {
    assert.equal(botDesign(lines.join("\n")), undefined);
  }
});

test("a stray blank line or trailing space does not hide a finished design", () => {
  const loose = [draft[0] + " ", "", ...draft.slice(1, 5), "```` "];
  assert.deepEqual(botDesign(loose.join("\n")), botDesign(draft.join("\n")));
});

test("a code block inside the instructions does not cut them short", () => {
  for (const code of ["```sh", "```"]) {
    const steps = ["Run the check.", code, "npm test", "```", "Never send mail."];
    assert.equal(botDesign([...draft.slice(0, 3), ...steps, "````", "try it"].join("\n")).instructions, steps.join("\n"));
    assert.equal(botDesign(["```skydocked-bot", ...draft.slice(1, 3), ...steps, "```"].join("\n")), undefined);
  }
});
