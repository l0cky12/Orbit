import assert from "node:assert/strict";
import { test } from "node:test";

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const only = async (client) => (await client.overview()).connectors[0];

export async function testConnectors(load) {
  const { agentdClient } = await load("/src/components/connectors/agentd.ts");
  const { sampleClient } = await load("/src/components/connectors/sample.ts");
  const { readLines, readPairs, statusOf, titleOf } = await load("/src/components/connectors/words.ts");
  const quick = () => sampleClient({ connectMs: 0, signInMs: 0 });

  test("each action calls its agentd route and sends no token of its own", async () => {
    const calls = [];
    const client = agentdClient(async (path, { method, headers, body }) => {
      calls.push([method, path, body && JSON.parse(body)]);
      assert.equal(new Headers(headers).has("authorization"), false);
      return Response.json({ connector: { name: "notes" } });
    });
    await client.overview();
    await client.add({ preset: "github", values: { token: "sample-token" } });
    await client.update("notes", { enabled: false });
    await client.startLogin("notes");
    await client.finishLogin("notes", "http://127.0.0.1:7777/oauth/callback?code=1");
    await client.cancelLogin("notes");
    await client.remove("notes");
    assert.deepEqual(calls, [
      ["GET", "/v1/connectors", undefined],
      ["POST", "/v1/connectors", { preset: "github", values: { token: "sample-token" } }],
      ["PATCH", "/v1/connectors/notes", { enabled: false }],
      ["POST", "/v1/connectors/notes/login", {}],
      ["POST", "/v1/connectors/notes/login/code", { callbackUrl: "http://127.0.0.1:7777/oauth/callback?code=1" }],
      ["POST", "/v1/connectors/notes/login/cancel", {}],
      ["DELETE", "/v1/connectors/notes", undefined],
    ]);
  });

  test("a refused change fails with the reason agentd gave", async () => {
    const client = agentdClient(async () => Response.json({ error: "there is no such connector" }, { status: 404 }));
    await assert.rejects(client.remove("notes"), /there is no such connector/);
  });

  test("the simulated GitHub connector connects and does not keep the token", async () => {
    const client = quick();
    await client.add({ preset: "github", values: { token: "sample-token" } });
    await settled();
    assert.equal(statusOf(await only(client)), "Connected, 3 tools");
    assert.doesNotMatch(JSON.stringify(await client.overview()), /sample-token/);
  });

  test("the simulated Google connector connects only after the sign-in", async () => {
    const client = quick();
    const { name } = await client.add({ preset: "google-workspace", values: { service: "drive", clientId: "id", clientSecret: "sample-secret" } });
    await settled();
    assert.equal(statusOf(await only(client)), "Needs you to sign in");
    await client.startLogin(name);
    await settled();
    await settled();
    assert.equal(statusOf(await only(client)), "Connected, 3 tools");
  });

  test("a simulated connector that is turned off lends no tools", async () => {
    const client = quick();
    await client.add({ preset: "github", values: { token: "sample-token" } });
    await settled();
    await client.update("github", { enabled: false });
    const { tools, ...connector } = await only(client);
    assert.deepEqual(tools, []);
    assert.equal(statusOf(connector), "Turned off");
  });

  test("a connector is titled by its app, and the user's own server by its name", async () => {
    const { presets } = await quick().overview();
    assert.equal(titleOf({ name: "github", preset: "github" }, presets), "GitHub");
    assert.equal(titleOf({ name: "google-calendar", preset: "google-workspace" }, presets), "Calendar");
    assert.equal(titleOf({ name: "tickets", preset: null }, presets), "tickets");
    assert.equal(titleOf({ name: "wiki", preset: "retired" }, presets), "wiki");
  });

  test("arguments and environment values are read one on each line", () => {
    assert.deepEqual(readLines(" -y \n\n@example/mcp-server\n"), ["-y", "@example/mcp-server"]);
    assert.deepEqual(readPairs("LOG_LEVEL=info\nQUERY=a=b\n"), { LOG_LEVEL: "info", QUERY: "a=b" });
    assert.throws(() => readPairs("LOG_LEVEL"), /NAME=value/);
  });
}
