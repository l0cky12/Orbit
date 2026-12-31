import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
const { agentdClient } = await load("/src/components/byo-boxes/client.ts");
const { sampleClient } = await load("/src/components/byo-boxes/sample.ts");
const { costOf } = await load("/src/core/byo-boxes.ts");
const spec = { name: "dev", region: "iad", size: "2x-2gb" };
const only = async (client) => (await client.overview())[0].status.boxes[0];

test("each cloud box action calls its agentd route and sends no token of its own", async () => {
  const calls = [];
  const connection = { desktopUrl: "https://dev.fly.dev/desktop", phone: { address: "https://dev.fly.dev", token: "sample-key" } };
  const client = agentdClient(async (path, { method, headers, body }) => {
    calls.push([method, path, body && JSON.parse(body)]);
    assert.equal(new Headers(headers).has("authorization"), false);
    return Response.json({ clouds: [], connection });
  });
  assert.deepEqual(await client.overview(), []);
  await client.saveToken("fly", "sample-token");
  await client.create("fly", spec);
  await client.start("fly", "dev");
  await client.stop("fly", "dev");
  assert.deepEqual(await client.connect("fly", "dev"), connection);
  await client.destroy("fly", "dev");
  await client.deleteToken("fly");
  assert.deepEqual(calls, [
    ["GET", "/v1/byo-boxes", undefined],
    ["PUT", "/v1/byo-boxes/fly/token", { value: "sample-token" }],
    ["POST", "/v1/byo-boxes/fly/boxes", spec],
    ["POST", "/v1/byo-boxes/fly/boxes/dev/start", {}],
    ["POST", "/v1/byo-boxes/fly/boxes/dev/stop", {}],
    ["POST", "/v1/byo-boxes/fly/boxes/dev/connect", {}],
    ["DELETE", "/v1/byo-boxes/fly/boxes/dev", undefined],
    ["DELETE", "/v1/byo-boxes/fly/token", undefined],
  ]);
});

test("a refused cloud box action fails with the reason agentd gave", async () => {
  const client = agentdClient(async () => Response.json({ error: "Fly.io has no room" }, { status: 503 }));
  await assert.rejects(client.create("fly", spec), /Fly\.io has no room/);
});

test("a simulated box starts, stops and goes away, and the token is not kept", async () => {
  const client = sampleClient({ changeMs: 0 });
  await client.saveToken("fly", "sample-token");
  await client.create("fly", spec);
  assert.equal((await only(client)).state, "starting");
  await settled();
  assert.equal((await only(client)).state, "running");
  await client.stop("fly", "dev");
  await settled();
  assert.equal((await only(client)).state, "stopped");
  await client.destroy("fly", "dev");
  assert.equal(await only(client), undefined);
  assert.doesNotMatch(JSON.stringify(await client.overview()), /sample-token/);
});

test("the cost of a box follows its state, and a stopped Hetzner server is not shown as free", async () => {
  const [fly, hetzner] = await sampleClient().overview();
  const cost = (cloud, state, size = cloud.sizes[0].id) => costOf(cloud, { ...spec, size, state });
  assert.match(cost(fly, "running"), /\$0\.019 an hour/);
  assert.match(cost(fly, "stopped"), /No compute cost/);
  assert.match(cost(hetzner, "stopped"), /costs the same/);
  assert.match(cost(fly, "unhealthy", null), /can still cost money/);
  assert.match(cost(hetzner, "running", "cx99"), /does not know the price/);
});

test("removing a simulated token hides the provider inventory until reconnection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = sampleClient({ changeMs: 10 });
  await client.saveToken("fly", "sample");
  await client.create("fly", spec);
  await client.create("fly", { ...spec, name: "gone" });
  t.mock.timers.tick(10);
  await client.destroy("fly", "gone");
  await client.deleteToken("fly");
  assert.deepEqual((await client.overview())[0].status, { state: "no_token" });
  await client.saveToken("hetzner", "other");
  await client.saveToken("fly", "replacement");
  const [fly, other] = await client.overview();
  assert.deepEqual(other.status.boxes, []);
  assert.deepEqual(fly.status.boxes, [{ ...spec, state: "running" }]);
});
