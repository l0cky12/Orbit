import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { agentdClient } = await load("/src/components/boxes/agentd.ts");
const { sampleClient } = await load("/src/components/boxes/sample.ts");
const { badgeOf, canCreate, noteOf } = await load("/src/components/boxes/words.ts");

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const host = (status) => ({ name: "homelab", address: "ssh://orbit@homelab", status, boxes: [] });
const ready = { state: "ready", engine: "29.0.0", hasImage: true, phoneReady: true };

test("each action calls its agentd route and sends no token of its own", async () => {
  const calls = [];
  const client = agentdClient(async (path, { method, headers, body }) => {
    calls.push([method, path, body && JSON.parse(body)]);
    assert.equal(new Headers(headers).has("authorization"), false);
    return Response.json({ hosts: [], box: {}, connection: {} });
  });
  await client.overview();
  await client.attach({ name: "homelab", address: "ssh://orbit@homelab" });
  await client.create("homelab", "research");
  await client.start("homelab", "research");
  await client.stop("homelab", "research");
  await client.connect("homelab", "research");
  await client.destroy("homelab", "research");
  await client.detach("homelab");
  assert.deepEqual(calls, [
    ["GET", "/v1/boxes", undefined],
    ["POST", "/v1/boxes/hosts", { name: "homelab", address: "ssh://orbit@homelab" }],
    ["POST", "/v1/boxes/hosts/homelab/boxes", { name: "research" }],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/start", {}],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/stop", {}],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/connect", {}],
    ["DELETE", "/v1/boxes/hosts/homelab/boxes/research", undefined],
    ["DELETE", "/v1/boxes/hosts/homelab", undefined],
  ]);
});

test("a refusal keeps the reason that agentd gave", async () => {
  const client = agentdClient(async () => Response.json({ error: "there is already a box named research" }, { status: 409 }));
  await assert.rejects(client.create("homelab", "research"), { message: "there is already a box named research" });
});

test("a host says why it cannot be used, and lends no box until it has the image", () => {
  assert.match(noteOf(host({ state: "error", kind: "host_unreachable", message: "No route to host" })), /No route to host/);
  assert.match(noteOf(host({ ...ready, hasImage: false })), /proxmox-box-host\.sh/);
  assert.match(noteOf(host({ ...ready, phoneReady: false })), /Only this computer/);
  assert.deepEqual([host(ready), host({ ...ready, hasImage: false }), host({ state: "error", kind: "host_denied", message: "no" })].map(canCreate), [true, false, false]);
});

test("each state of a box has its own words", () => {
  assert.equal(new Set(["starting", "running", "unhealthy", "stopped"].map(badgeOf)).size, 4);
});

test("a simulated box starts, stops and goes away", async () => {
  const client = sampleClient({ startMs: 0 });
  const state = async () => (await client.overview())[0].boxes[0]?.state;
  await client.attach({ name: "homelab", address: "ssh://orbit@homelab" });
  await client.create("homelab", "research");
  assert.equal(await state(), "starting");
  await settled();
  assert.equal(await state(), "running");
  await client.stop("homelab", "research");
  assert.equal(await state(), "stopped");
  await assert.rejects(client.create("homelab", "research"), /already a box/);
  await client.destroy("homelab", "research");
  assert.equal(await state(), undefined);
});

test("detaching a simulated host hides its boxes until the same address returns", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = sampleClient({ startMs: 10 });
  const address = "ssh://orbit@home";
  await client.attach({ name: "old", address });
  await client.create("old", "live");
  await client.create("old", "gone");
  t.mock.timers.tick(10);
  await client.destroy("old", "gone");
  await client.create("old", "booting");
  await client.detach("old");
  assert.deepEqual(await client.overview(), []);
  await client.attach({ name: "old", address: "ssh://orbit@other" });
  t.mock.timers.tick(10);
  await client.attach({ name: "new", address });
  const [other, home] = await client.overview();
  assert.deepEqual(other.boxes, []);
  assert.deepEqual(home.boxes, [{ name: "booting", state: "running" }, { name: "live", state: "running" }]);
});
