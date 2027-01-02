import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { agentdRules, sampleRules } = await load("/src/components/dialogs/tool-rules.ts");

const tool = (more = {}) => ({ name: "write_file", description: "", available: true, default: "ask", reason: "writes a file", rule: null, allowRefused: null, ...more });

test("demo rules keep all three lists and the shared reviewer", async () => {
  const client = sampleRules();
  const defaults = await client.getPermissions();
  assert.deepEqual(defaults.neverAllow, []);
  const settings = { ...defaults, askFirst: ["Orders"], neverAsk: ["Drafts"], neverAllow: ["Deletes"], reviewer: { provider: "sample", model: "small" } };
  await client.setPermissions(settings);
  assert.deepEqual(await client.getPermissions(), settings);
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

test("the simulated rules keep a pick, reject an unconditional Allow rule for network commands, and export both formats", async () => {
  const rules = sampleRules();
  await rules.set("write_file", "deny");
  assert.equal((await rules.list()).find(({ name }) => name === "write_file").rule, "deny");
  await assert.rejects(rules.set("run_command_with_network", "allow"), /cannot be set to allow/);
  const network = (await rules.list()).find(({ name }) => name === "run_command_with_network");
  assert.equal(network.default, "ask");
  assert.match(network.allowRefused, /saved secret/);
  assert.match(await rules.exportHistory("csv"), /^at,sessionId,callId,tool,decision,decidedBy,reason,note\r\n/);
  assert.equal(JSON.parse(await rules.exportHistory("json")).entries.length, 2);
});

test("permissions use the settings route and send the full settings object", async () => {
  const settings = {
    mode: "auto", askFirst: [], neverAsk: [], computer: "auto", groups: {},
    routeThroughComputer: false, routeActive: false, certs: [], cloud: true,
  };
  const sent = [];
  const rules = agentdRules(async (path, { method, body }) => {
    sent.push({ path, method, body });
    return Response.json(body ? JSON.parse(body) : settings);
  });
  assert.deepEqual(await rules.getPermissions(), settings);
  const change = { ...settings, groups: { "mcp__calendar:reads": "ask" } };
  assert.deepEqual(await rules.setPermissions(change), change);
  assert.deepEqual(sent, [
    { path: "/v1/permissions", method: "GET", body: undefined },
    { path: "/v1/permissions", method: "PUT", body: JSON.stringify(change) },
  ]);
});

test("removing a demo app clears its grants and retains its blocks", async () => {
  const rules = sampleRules();
  const app = { server: "gmail" };
  const [read, other] = await rules.list(app);
  await rules.setPermissions({ actions: [read], rule: "allow" });
  await rules.setPermissions({ actions: [other], rule: "deny" });
  rules.clearGrants(app.server);
  assert.deepEqual((await rules.list(app)).map(tool => tool.rule), [null, "deny", null, null]);
});
