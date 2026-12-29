import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { agentdClient } = await load("/src/components/connectors/agentd.ts");
const { sampleClient } = await load("/src/components/connectors/sample.ts");
const { badgeOf, noteOf } = await load("/src/components/connectors/words.ts");

const checked = { checkedAt: "2026-12-24T10:00:00.000Z", latencyMs: 37, toolErrors: [] };
const server = { type: "http", url: "https://notes.example/mcp", auth: { type: "oauth", hasClient: true, signedIn: false } };
const connector = (status, more = {}) => ({ status, error: null, toolCount: 3, server, health: checked, ...more });

test("each status has its own badge, and only a connected one shows the latency", () => {
  assert.deepEqual(
    ["connected", "connecting", "needs_sign_in", "error", "disabled"].map((status) => badgeOf(connector(status))),
    ["Connected, 37 ms", "Connecting", "Needs sign-in", "Error", "Disabled"],
  );
  assert.equal(badgeOf(connector("connected", { health: { ...checked, latencyMs: null } })), "Connected");
});

test("the note under a connector says why it failed, or how many tools it lends and when it was checked", () => {
  assert.equal(noteOf(connector("error", { error: "fetch failed" })), "Could not connect: fetch failed");
  assert.equal(noteOf(connector("needs_sign_in")), "Needs you to sign in");
  assert.match(noteOf(connector("connected")), /^3 tools, checked at \S/);
  assert.equal(noteOf(connector("connected", { health: { ...checked, checkedAt: null } })), "3 tools");
  assert.equal(noteOf(connector("disabled")), "Turned off");
});

test("a check calls its agentd route", async () => {
  const calls = [];
  const client = agentdClient(async (path, { method }) => {
    calls.push([method, path]);
    return Response.json({ connector: { name: "my notes" } });
  });
  await client.check("my notes");
  assert.deepEqual(calls, [["POST", "/v1/connectors/my%20notes/check"]]);
});

test("the simulated connector records a check", async () => {
  const client = sampleClient({ connectMs: 0, signInMs: 0 });
  await client.add({ preset: "github", values: { token: "sample-token" } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const { health } = await client.check("github");
  assert.equal(typeof health.latencyMs, "number");
  assert.ok(Date.parse(health.checkedAt) > 0);
});

test("a simulated health check preserves a sign-in attempt and respects cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cancel of [false, true]) {
    const client = sampleClient({ signInMs: 10, connectMs: 1 });
    await client.add({ preset: "github", values: {} });
    await client.startLogin("github");
    const { health } = await client.check("github");
    if (cancel) await client.cancelLogin("github");
    t.mock.timers.tick(10);
    t.mock.timers.tick(1);
    const [result] = (await client.overview()).connectors;
    assert.equal(result.login, null);
    assert.deepEqual(result.health, health);
    assert.equal(result.server.auth.signedIn, !cancel);
    assert.equal(result.status, cancel ? "needs_sign_in" : "connected");
  }
});
