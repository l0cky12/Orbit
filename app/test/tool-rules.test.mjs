import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { agentdRules, noteOf, ruleAfterPick, sampleRules } = await load("/src/components/dialogs/tool-rules.ts");

const tool = (more = {}) => ({ name: "write_file", description: "", available: true, default: "ask", reason: "writes a file", rule: null, allowRefused: null, ...more });

test("picking the default clears the rule, and any other pick sets it", () => {
  assert.equal(ruleAfterPick(tool(), "ask"), null);
  assert.equal(ruleAfterPick(tool({ rule: "deny" }), "ask"), null);
  assert.equal(ruleAfterPick(tool(), "allow"), "allow");
  assert.equal(ruleAfterPick(tool({ default: "allow" }), "deny"), "deny");
});

test("a row says the default, why it asks, and when its tool is gone", () => {
  assert.equal(noteOf(tool()), "Default: Ask · writes a file");
  assert.equal(noteOf(tool({ default: "allow", reason: "" })), "Default: Allow");
  assert.equal(noteOf(tool({ allowRefused: "Always asks." })), "Default: Ask · Always asks.");
  assert.equal(noteOf(tool({ available: false })), "Not connected now · Default: Ask · writes a file");
});

test("the agentd client sends each change to its route and reports a refusal", async () => {
  const sent = [];
  const answers = {
    "GET /v1/tools": [200, JSON.stringify({ tools: [tool()] })],
    "PUT /v1/tools/mcp__a__b%2Fc/rule": [200, "{}"],
    "DELETE /v1/tools/write_file/rule": [200, "{}"],
    "PUT /v1/tools/run_command_with_network/rule": [400, JSON.stringify({ error: "run_command_with_network cannot be set to allow." })],
    "GET /v1/approvals/history?format=csv": [200, "at,sessionId\r\n"],
  };
  const rules = agentdRules(async (path, init) => {
    const line = `${init.method} ${path}`;
    sent.push([line, init.body]);
    const [status, body] = answers[line];
    return new Response(body, { status });
  });
  assert.deepEqual(await rules.list(), [tool()]);
  await rules.set("mcp__a__b/c", "deny");
  await rules.set("write_file", null);
  await assert.rejects(rules.set("run_command_with_network", "allow"), /cannot be set to allow/);
  assert.equal(await rules.exportHistory("csv"), "at,sessionId\r\n");
  assert.deepEqual(sent.slice(1, 3), [["PUT /v1/tools/mcp__a__b%2Fc/rule", '{"rule":"deny"}'], ["DELETE /v1/tools/write_file/rule", undefined]]);
});

test("the simulated rules keep a pick, refuse allow where it always asks, and export both formats", async () => {
  const rules = sampleRules();
  await rules.set("write_file", "deny");
  assert.equal((await rules.list()).find(({ name }) => name === "write_file").rule, "deny");
  await assert.rejects(rules.set("run_command_with_network", "allow"), /cannot be set to allow/);
  assert.match(await rules.exportHistory("csv"), /^at,sessionId,callId,tool,decision,decidedBy,reason,note\r\n/);
  assert.equal(JSON.parse(await rules.exportHistory("json")).entries.length, 2);
});
