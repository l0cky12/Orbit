import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { agentdClient } = await load("/src/components/boxes/agentd.ts");
const { sampleClient } = await load("/src/components/boxes/sample.ts");
const { directory, freeName } = await load("/src/components/boxes/placement.ts");
const { badgeOf, canCreate, noteOf } = await load("/src/components/boxes/words.ts");

const listedId = async (client, name) => (await client.overview())[0].boxes.find((box) => box.name === name).instanceId;
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const host = (status) => ({ name: "homelab", address: "ssh://skydocked@homelab", status, boxes: [] });
const research = { host: "homelab", box: "research" };
const ready = { state: "ready", engine: "29.0.0", hasImage: true, phoneReady: true };

test("each action calls its agentd route and sends no token of its own", async () => {
  const calls = [];
  const client = agentdClient(async (path, { method, headers, body }) => {
    calls.push([method, path, body && JSON.parse(body)]);
    assert.equal(new Headers(headers).has("authorization"), false);
    return Response.json({ hosts: [], detected: [], placement: {}, box: {}, connection: {} });
  });
  await client.overview();
  await client.discovery();
  await client.placement();
  await client.check({ name: "homelab", address: "ssh://skydocked@homelab" });
  await client.attach({ name: "homelab", address: "ssh://skydocked@homelab" });
  await client.provision("homelab", "research", null, false);
  await client.provision("homelab", "ledger", "ada", true);
  const reviewed = { ...research, instanceId: "a19c" };
  await client.setDefault(reviewed);
  await client.setDefault(null);
  await client.assign("ada", reviewed);
  await client.assign("ada", null);
  await client.screen("ada");
  await client.start("homelab", "research");
  await client.stop("homelab", "research");
  await client.connect("homelab", "research");
  await client.destroy("homelab", "research", "a19c");
  await client.detach("homelab");
  assert.deepEqual(calls, [
    ["GET", "/v1/boxes", undefined],
    ["GET", "/v1/boxes/discovery", undefined],
    ["GET", "/v1/boxes/placement", undefined],
    ["POST", "/v1/boxes/hosts/check", { name: "homelab", address: "ssh://skydocked@homelab" }],
    ["POST", "/v1/boxes/hosts", { name: "homelab", address: "ssh://skydocked@homelab" }],
    ["POST", "/v1/boxes/hosts/homelab/provision", { name: "research", bot: null, isPrivate: false }],
    ["POST", "/v1/boxes/hosts/homelab/provision", { name: "ledger", bot: "ada", isPrivate: true }],
    ["PUT", "/v1/boxes/placement/default", { target: reviewed }],
    ["PUT", "/v1/boxes/placement/default", { target: null }],
    ["PUT", "/v1/boxes/placement/bots/ada", { target: reviewed }],
    ["PUT", "/v1/boxes/placement/bots/ada", { target: null }],
    ["POST", "/v1/boxes/placement/bots/ada/screen", {}],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/start", {}],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/stop", {}],
    ["POST", "/v1/boxes/hosts/homelab/boxes/research/connect", {}],
    ["DELETE", "/v1/boxes/hosts/homelab/boxes/research/instances/a19c", undefined],
    ["DELETE", "/v1/boxes/hosts/homelab", undefined],
  ]);
});

test("the check hands on the fingerprint of an unknown certificate, and nothing when all is well", async () => {
  const host = { name: "lab", address: "https://self-signed.home.arpa", platform: "pve", token: "t" };
  const answers = [{ certificate: "AA:BB" }, { certificate: null }, {}];
  const client = agentdClient(async () => Response.json(answers.shift()));
  assert.deepEqual([await client.check(host), await client.check(host), await client.check(host)], ["AA:BB", null, null]);
  const sample = sampleClient();
  const certificate = await sample.check(host);
  assert.match(certificate, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(await sample.check({ ...host, settings: { certificate } }), null);
});

test("a refusal keeps the reason that agentd gave", async () => {
  const client = agentdClient(async () => Response.json({ error: "there is already a box named research" }, { status: 409 }));
  await assert.rejects(client.provision("homelab", "research", null, false), { message: "there is already a box named research" });
});

test("Docker can download a missing image, but an unreachable host cannot create computers", () => {
  assert.match(noteOf(host({ state: "error", kind: "host_unreachable", message: "No route to host" })), /No route to host/);
  assert.match(noteOf(host({ ...ready, hasImage: false })), /downloads/);
  assert.match(noteOf(host({ ...ready, phoneReady: false })), /Only this PC/);
  assert.deepEqual([host(ready), host({ ...ready, hasImage: false }), host({ state: "error", kind: "host_denied", message: "no" })].map(canCreate), [true, true, false]);
});

test("a hypervisor without its image cannot create computers, because nothing downloads one", () => {
  assert.equal(canCreate({ ...host({ ...ready, hasImage: false }), platform: "pve" }), false);
  assert.equal(canCreate({ ...host(ready), platform: "pve" }), true);
});

test("each state of a computer has its own words, and a failed setup is not a computer that went quiet", () => {
  assert.equal(badgeOf({ state: "unhealthy", detail: "The machine changed", conflict: true }), "Assignment conflict");
  const boxes = ["starting", "running", "unhealthy", "stopped"].map((state) => ({ name: "research", state }));
  assert.equal(new Set([...boxes, { name: "research", state: "unhealthy", detail: "No image" }].map(badgeOf)).size, 5);
});

test("a simulated computer starts, stops and goes away", async () => {
  const client = sampleClient({ setupMs: 0 });
  const state = async () => (await client.overview())[0].boxes[0]?.state;
  await client.attach({ name: "homelab", address: "ssh://skydocked@homelab", token: "secret" });
  assert.equal(JSON.stringify(await client.overview()).includes("secret"), false);
  await client.provision("homelab", "research", null, false);
  assert.equal(await state(), "starting");
  await settled();
  assert.equal(await state(), "running");
  await client.stop("homelab", "research");
  assert.equal(await state(), "stopped");
  await assert.rejects(client.provision("homelab", "research", null, false), /already a computer/);
  await client.destroy("homelab", "research", await listedId(client, "research"));
  assert.equal(await state(), undefined);
});

test("reviews keep the selected instance when polling finds a replacement", async () => {
  const client = sampleClient({ setupMs: 0 });
  await client.attach({ name: "homelab", address: "ssh://skydocked@homelab" });
  await client.provision("homelab", "research", null, false);
  const current = async () => directory(await client.overview(), await client.placement(), []);
  const selected = (await current()).shared[0];
  const reviewed = (await current()).review(selected);
  assert.equal(reviewed.instanceId, await listedId(client, "research"));
  await client.destroy("homelab", "research", reviewed.instanceId);
  await client.provision("homelab", "research", null, false);
  assert.equal((await current()).review(selected), undefined, "polling before Review change must not substitute the replacement");
  assert.equal((await current()).review(reviewed), undefined);
  await assert.rejects(client.assign("ada", reviewed), /changed/);
  await assert.rejects(client.setDefault(reviewed), /changed/);
  assert.deepEqual(await client.placement(), { defaultBox: null, assignments: [], privateBoxes: [] });
  const legacy = directory([lab], await client.placement(), []);
  assert.equal(legacy.review(legacy.select(research)), undefined);
  assert.equal(legacy.review(null), null);
});

test("a confirmation stays bound to the displayed computer while the inventory changes", async () => {
  const client = sampleClient({ setupMs: 0 });
  await client.attach({ name: "lab", address: "ssh://skydocked@homelab" });
  await client.provision("lab", "research", null, false);
  const original = await listedId(client, "research");
  await client.destroy("lab", "research", original);
  await client.provision("lab", "research", null, false);
  await assert.rejects(client.destroy("lab", "research", original), /changed/);
  assert.notEqual(await listedId(client, "research"), original);
});

test("the simulation refuses what agentd refuses", async () => {
  const client = sampleClient({ setupMs: 0 });
  await assert.rejects(client.check({ name: "attic", address: "ssh://me@offline" }), /No answer/);
  await client.attach({ name: "homelab", address: "ssh://skydocked@homelab" });
  await client.provision("homelab", "research", null, false);
  await client.provision("homelab", "ledger", "ada", true);
  const ledger = { host: "homelab", box: "ledger" };
  assert.deepEqual((await client.placement()).assignments, [{ bot: "ada", target: ledger }]);
  const privateBox = { ...ledger, instanceId: await listedId(client, "ledger") };
  await assert.rejects(client.assign("grace", privateBox), /private/);
  await assert.rejects(client.setDefault(privateBox), /private/);
  await client.setDefault({ ...research, instanceId: await listedId(client, "research") });
  await assert.rejects(client.destroy("homelab", "research", await listedId(client, "research")), /default/);
  await client.setDefault(null);
  await client.destroy("homelab", "research", await listedId(client, "research"));
  await assert.rejects(client.detach("homelab"), /move its bots/);
  await client.assign("ada", null);
  await client.detach("homelab");
});

test("a failed setup says why, and can be deleted while a bot is assigned", async () => {
  const client = sampleClient({ setupMs: 0 });
  await client.attach({ name: "lab", address: "local", platform: "vb", settings: { image: "/missing.vdi" } });
  await client.provision("lab", "research", "ada", false);
  await settled();
  const [{ boxes: [box] }] = await client.overview();
  assert.equal(box.state, "unhealthy");
  assert.match(box.detail, /image/);
  await client.destroy("lab", "research", box.instanceId);
  assert.deepEqual((await client.placement()).assignments, []);
});

const bot = (id, more) => ({ id, name: id, ...more });
const boxes = (...names) => names.map((name) => ({ name, state: "running" }));
const ledger = { host: "homelab", box: "ledger" };
const lab = { ...host(ready), boxes: [...boxes("ledger", "research"), { name: "broken", state: "unhealthy", detail: "No image" }] };

test("the roster has no rooms and no archived bots, and a bot without an assignment follows the default", () => {
  const roster = [bot("ada"), bot("grace"), bot("room", { shared: true }), bot("old", { hidden: true })];
  const data = directory([lab], { defaultBox: research, assignments: [{ bot: "ada", target: ledger }], privateBoxes: [{ bot: "ada", target: ledger }] }, roster);
  assert.deepEqual(data.bots.map(({ id }) => id), ["ada", "grace"]);
  assert.deepEqual(data.members(research).map(({ id }) => id), ["grace"]);
  assert.deepEqual(data.members(null), []);
  assert.deepEqual(data.shared, [{ ...research, instanceId: undefined }], "a private computer and a failed one cannot be shared");
  assert.deepEqual(data.reserved("ada"), ledger);
  assert.deepEqual([research, ledger, { host: "homelab", box: "broken" }].map(data.inUse), [true, true, false]);
});

test("a computer is named by its place, and two hosts on this PC stay apart", () => {
  const none = { defaultBox: null, assignments: [], privateBoxes: [] };
  const docker = { name: "this-pc", address: "unix:///var/run/docker.sock", status: ready, boxes: [] };
  const vb = { name: "this-pc-vb", address: "local", platform: "vb", status: ready, boxes: [] };
  const label = (hosts, name) => directory(hosts, none, []).labelOf({ host: name, box: "research" });
  assert.equal(label([docker, lab], "this-pc"), "research · This PC");
  assert.equal(label([docker, lab], "homelab"), "research · homelab");
  assert.notEqual(label([docker, vb], "this-pc"), label([docker, vb], "this-pc-vb"));
  assert.equal(directory([], none, []).labelOf(null), "Directly on this PC");
});

test("a suggested name skips the ones in use", () => {
  assert.equal(freeName("this-pc", []), "this-pc");
  assert.equal(freeName("this-pc", ["this-pc", "this-pc-2"]), "this-pc-3");
});

test("detaching a simulated host hides its boxes until the same address returns", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = sampleClient({ setupMs: 10 });
  const address = "ssh://skydocked@home";
  await client.attach({ name: "old", address });
  await client.provision("old", "live", null, false);
  await client.provision("old", "gone", null, false);
  t.mock.timers.tick(10);
  await client.destroy("old", "gone", await listedId(client, "gone"));
  await client.provision("old", "booting", null, false);
  await client.detach("old");
  assert.deepEqual(await client.overview(), []);
  await client.attach({ name: "old", address: "ssh://skydocked@other" });
  t.mock.timers.tick(10);
  await client.attach({ name: "new", address });
  const [other, home] = await client.overview();
  assert.deepEqual(other.boxes, []);
  assert.deepEqual(home.boxes.map(({ name, state }) => ({ name, state })), [{ name: "booting", state: "running" }, { name: "live", state: "running" }]);
});

test("VM notes explain the host independently of its engine version", () => {
  for (const platform of ["hv", "pve", "nas", "vs", "vb"]) {
    for (const engine of ["", "8.2", "VirtualBox 7"]) {
      const available = { ...host({ ...ready, engine }), platform };
      assert.match(noteOf(available), /VM|virtual machine/i, platform);
      assert.match(noteOf({ ...available, status: { ...ready, engine, hasImage: false } }), /image/i);
    }
  }
});

test("Home labels local sockets, direct execution and remote hosts from the daemon's perspective", () => {
  const docker = { ...host(ready), name: "local-docker", address: "unix:///var/run/docker.sock" };
  const data = directory([docker, lab], { defaultBox: null, assignments: [], privateBoxes: [] }, [], "home");
  assert.equal(data.labelOf(null), "Directly on the Home server");
  assert.equal(data.labelOf({ host: docker.name, box: "work" }), "work · Home server");
  assert.equal(data.labelOf(research), "research · homelab");
});

test("a private computer review never substitutes another bot after a roster or reservation change", () => {
  const ada = bot("ada");
  const grace = bot("grace");
  const request = { host: lab, name: "workspace", bot: ada, isPrivate: true };
  const latest = (bots, privateBoxes = [], hosts = [lab]) =>
    directory(hosts, { defaultBox: null, assignments: [], privateBoxes }, bots, "home");
  assert.equal(latest([grace, ada]).canProvision(request), true);
  assert.equal(latest([grace]).canProvision(request), false);
  assert.equal(latest([ada, grace], [{ bot: "ada", target: ledger }]).canProvision(request), false);
  assert.equal(latest([ada, grace], [{ bot: "ada", target: { ...ledger, host: "offline" } }]).canProvision(request), false);
  assert.equal(latest([ada, grace], [], [{ ...lab, address: "ssh://other" }]).canProvision(request), false);
  assert.equal(latest([grace]).canProvision({ ...request, isPrivate: false, bot: undefined }), true);
});
