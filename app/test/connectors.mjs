import assert from "node:assert/strict";
import { test } from "node:test";

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const only = async (client) => (await client.overview()).connectors[0];

export async function testConnectors(load) {
  const { agentdClient } = await load("/src/components/connectors/agentd.ts");
  const { sampleClient } = await load("/src/components/connectors/sample.ts");
  const { readAuth, readLines, readPairs, statusOf, summaryOf, titleOf } = await load("/src/components/connectors/words.ts");
  globalThis.location = new URL("http://skydocked.test/");
  globalThis.requestAnimationFrame = setImmediate;
  const { client: pageClient } = await load("/src/components/connectors/client.ts");
  const { change, titleFor } = await load("/src/components/connectors/state.ts");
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
    await client.add({ preset: "vercel", cli: true });
    await client.cliLogin("vercel");
    await client.update("notes", { enabled: false });
    await client.update("notes", { token: "new-sample-token" });
    await client.reconnect("notes");
    await client.startLogin("notes");
    await client.startLogin("tailscale", "attempt-1", "0123456789abcdef");
    await client.removeAccount("tailscale", "0123456789abcdef");
    await client.finishLogin("notes", "http://127.0.0.1:7777/oauth/callback?code=1");
    await client.cancelLogin("notes");
    await client.cancelLogin("tailscale", "attempt-1");
    await client.remove("notes");
    assert.deepEqual(calls, [
      ["GET", "/v1/connectors", undefined],
      ["POST", "/v1/connectors", { preset: "github", values: { token: "sample-token" } }],
      ["POST", "/v1/connectors", { preset: "vercel", cli: true }],
      ["GET", "/v1/connectors/cli/vercel", undefined],
      ["PATCH", "/v1/connectors/notes", { enabled: false }],
      ["PATCH", "/v1/connectors/notes", { token: "new-sample-token" }],
      ["POST", "/v1/connectors/notes/reconnect", {}],
      ["POST", "/v1/connectors/notes/login", {}],
      ["POST", "/v1/connectors/tailscale/accounts/0123456789abcdef/login", { attempt: "attempt-1" }],
      ["DELETE", "/v1/connectors/tailscale/accounts/0123456789abcdef", undefined],
      ["POST", "/v1/connectors/notes/login/code", { callbackUrl: "http://127.0.0.1:7777/oauth/callback?code=1" }],
      ["POST", "/v1/connectors/notes/login/cancel", {}],
      ["POST", "/v1/connectors/tailscale/login/cancel", { attempt: "attempt-1" }],
      ["DELETE", "/v1/connectors/notes", undefined],
    ]);
  });

  test("a refused change fails with the reason agentd gave", async () => {
    const client = agentdClient(async () => Response.json({ error: "there is no such connector" }, { status: 404 }));
    await assert.rejects(client.remove("notes"), /there is no such connector/);
  });

  test("an answer that agentd did not write says so in words", async () => {
    const page = agentdClient(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    await assert.rejects(page.reconnect("notes"), /agentd gave no usable answer \(HTTP 502\)/);
    const wrongServer = agentdClient(async () => new Response("<html>Skydocked</html>"));
    await assert.rejects(wrongServer.overview(), /agentd gave no usable answer \(HTTP 200\)/);
  });

  test("a connector that lost its sign-in says what it needs, and never that it is connected", () => {
    const waiting = (server) => ({ status: "needs_sign_in", error: "the service refused it", toolCount: null, server });
    assert.equal(summaryOf(waiting({ type: "service", auth: { type: "token" } })), "Needs a new token: the service refused it");
    assert.equal(summaryOf(waiting({ type: "http", auth: { type: "oauth" } })), "Needs you to sign in: the service refused it");
    assert.equal(summaryOf(waiting({ type: "service", auth: { type: "cli" } })), "Needs you to sign in: the service refused it");
    assert.equal(summaryOf({ ...waiting({ type: "stdio" }), status: "error", error: "it stopped" }), "Could not connect: it stopped");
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

  test("the simulated Tailscale connector adds accounts, switches the default and removes them", async () => {
    const client = quick();
    const logins = async () => (await only(client)).server.accounts.map(({ login }) => login);
    const signIn = async () => {
      await client.startLogin("tailscale");
      await settled();
      await settled();
    };
    await client.add({ preset: "tailscale", values: {} });
    assert.equal(statusOf(await only(client)), "Needs you to sign in");
    await signIn();
    await signIn();
    assert.deepEqual(await logins(), ["you@example.com", "you@work.example"]);
    assert.equal(statusOf(await only(client)), "Connected, 6 tools");
    const [first, second] = (await only(client)).server.accounts;
    await client.update("tailscale", { defaultAccount: second.id });
    assert.deepEqual(await logins(), ["you@work.example", "you@example.com"]);
    await client.removeAccount("tailscale", second.id);
    await client.removeAccount("tailscale", first.id);
    assert.deepEqual(await logins(), []);
    assert.equal(statusOf(await only(client)), "Needs you to sign in");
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

  test("a change is on the page when it ends, even when a poll asks after it", async () => {
    const answers = [];
    pageClient.overview = () => new Promise((resolve) => answers.push(resolve));
    const gmail = { name: "google-gmail", preset: null, status: "connecting", login: null };
    const poll = () => change(async () => undefined);
    let ended = false;
    const added = change(async () => gmail).then(() => (ended = true));
    await settled();
    const polled = poll();
    await settled();
    answers[0]({ connectors: [], presets: [] });
    await settled();
    assert.equal(ended, false);
    answers[1]({ connectors: [{ ...gmail, preset: "mail" }], presets: [{ id: "mail", label: "Gmail", fields: [] }] });
    await Promise.all([added, polled]);
    assert.equal(titleFor("google-gmail"), "Gmail");
  });

  test("the answer to a change is on the page even when the refresh after it fails", async () => {
    const drive = { name: "google-drive", preset: null, status: "connected", login: null };
    pageClient.overview = async () => ({ connectors: [drive], presets: [{ id: "files", label: "Drive", fields: [] }] });
    await change(async () => undefined);
    assert.equal(titleFor("google-drive"), "google-drive");
    pageClient.overview = async () => Promise.reject(new Error("agentd is gone"));
    await change(async () => ({ ...drive, preset: "files", status: "connecting" }));
    assert.equal(titleFor("google-drive"), "Drive");
  });

  test("a connector is titled by its app, and the user's own server by its name", async () => {
    const { presets } = await quick().overview();
    assert.equal(titleOf({ name: "github", preset: "github" }, presets), "GitHub");
    assert.equal(titleOf({ name: "google-calendar", preset: "google-workspace" }, presets), "Calendar");
    assert.equal(titleOf({ name: "tickets", preset: null }, presets), "tickets");
    assert.equal(titleOf({ name: "wiki", preset: "retired" }, presets), "wiki");
  });

  test("a header, a client ID or nothing decides how a server signs in", () => {
    const blank = { headerKey: "", headerValue: "", clientId: "", clientSecret: "", scope: "" };
    assert.deepEqual(readAuth(blank), { type: "none" });
    assert.deepEqual(readAuth({ ...blank, headerKey: "X-Api-Key", headerValue: "key-12345" }), { type: "token", header: "X-Api-Key", token: "key-12345" });
    for (const headerValue of ["Bearer key-12345", "bearer  key-12345", "key-12345"])
      assert.deepEqual(readAuth({ ...blank, headerKey: "Authorization", headerValue }), { type: "token", header: "Authorization", token: "key-12345" });
    assert.throws(() => readAuth({ ...blank, headerKey: "authorization", headerValue: "Basic dXNlcjpwYXNz" }), /only a Bearer token/);
    assert.deepEqual(readAuth({ ...blank, clientId: "my-client", scope: "read" }), { type: "oauth", clientId: "my-client", scope: "read" });
    assert.throws(() => readAuth({ ...blank, headerKey: "X-Api-Key", headerValue: "key-12345", clientId: "my-client" }), /not both/);
  });

  test("arguments and environment values are read one on each line", () => {
    assert.deepEqual(readLines(" -y \n\n@example/mcp-server\n"), ["-y", "@example/mcp-server"]);
    assert.deepEqual(readPairs("LOG_LEVEL=info\nQUERY=a=b\n"), { LOG_LEVEL: "info", QUERY: "a=b" });
    assert.throws(() => readPairs("LOG_LEVEL"), /NAME=value/);
  });
}
