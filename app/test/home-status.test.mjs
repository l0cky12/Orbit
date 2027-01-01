import assert from "node:assert/strict";
import { test } from "node:test";
import { openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });

const { createHomeSync, domainOf, draftsOnDevice, managedCloud, syncWords } = await load("/src/native/home.ts");
const { freshBot } = await load("/src/core/mock.ts");

const ada = freshBot("ada", { name: "Ada", color: "blue", shape: "pebble" });
const entry = ({ id, name }) => ({ id, name, instructions: "", selection: null, profile: null });
const profile = (revision, bots) => ({
  revision, bots: bots.map(entry), byBot: Object.fromEntries(bots.map(({ id }) => [id, `session-${id}`])), botByRoutine: {},
});

test("a managed address shows its domain, and anything else asks for an address", () => {
  assert.deepEqual(managedCloud({ kind: "local", cloudUrl: "https://cloud.skydocked.test/" }), { address: "https://cloud.skydocked.test", domain: "cloud.skydocked.test" });
  assert.deepEqual(managedCloud({ kind: "local", cloudUrl: " https://cloud.skydocked.test:8443 " }), { address: "https://cloud.skydocked.test:8443", domain: "cloud.skydocked.test:8443" });
  for (const status of [
    { kind: "local" }, { kind: "local", cloudUrl: "" }, { kind: "local", cloudUrl: "not a url" }, { kind: "local", cloudUrl: "ftp://cloud.skydocked.test" },
    { kind: "local", cloudUrl: 7 }, { kind: "error", message: "x", cloudUrl: "https://cloud.skydocked.test" },
    { kind: "home", server: "https://cloud.skydocked.test", account: { id: "a", email: "a@b.c" }, cloudUrl: "https://cloud.skydocked.test" },
  ]) assert.equal(managedCloud(status), undefined, JSON.stringify(status));
  assert.equal(domainOf("https://cloud.skydocked.test"), "cloud.skydocked.test");
  assert.equal(domainOf("nonsense"), "nonsense");
});

test("the words never say a bot change saved before Skydocked Home confirmed it", () => {
  const status = (state, extra = {}) => ({ state, error: "", unsaved: false, ...extra });
  for (const state of ["loading", "pending", "offline", "unsent", "conflict"]) {
    const { label, note } = syncWords(status(state, { unsaved: true, error: "No connection." }));
    assert.doesNotMatch(label, /^Bots saved/, state);
    assert.match(`${label} ${note}`, /this device|Saving|Checking/, state);
  }
  assert.equal(syncWords(status("saved")).label, "Bots saved to Skydocked Home");
  assert.equal(syncWords(status("pending")).label, "Saving bot changes…");
  assert.equal(syncWords(status("offline", { error: "No connection." })).label, "Skydocked Home is offline");
  const offline = syncWords(status("offline", { unsaved: true, error: "No connection." }));
  assert.equal(offline.label, "Bot changes are only on this device");
  assert.match(offline.note, /No connection\. They have not saved to Skydocked Home/);
  assert.match(syncWords(status("unsent", { unsaved: true })).label, /have not saved/);
  assert.equal(syncWords(status("conflict")).note, "");
});

test("a device counts nonempty drafts until Home can tell it which bots still exist", () => {
  const drafts = { ada: "Hello", bob: "   ", gone: "left behind", jo: "" };
  assert.equal(draftsOnDevice(drafts), 2);
  assert.equal(draftsOnDevice(drafts, []), 0);
  assert.equal(draftsOnDevice(drafts, [{ id: "ada" }, { id: "bob" }, { id: "jo" }]), 1);
  assert.equal(draftsOnDevice({}, [{ id: "ada" }]), 0);
});

test("a bot change shows as unsaved while it is pending, offline and after a restart, and not once it saved", async () => {
  let down = false;
  const gate = { current: Promise.resolve() };
  let remote = profile(3, [ada]);
  const api = {
    homeProfile: () => { if (down) throw new Error("Offline"); return remote; },
    homeRevision: () => { if (down) throw new Error("Offline"); return remote.revision; },
    async saveHomeProfile(base, bots) {
      await gate.current;
      if (down) throw new Error("Offline");
      if (base !== remote.revision) throw "Bots changed on another device.";
      return remote = profile(base + 1, bots.map(({ id, name }) => ({ id, name })));
    },
  };
  let shown = [];
  const sync = createHomeSync(api, (bots) => { shown = bots; }, () => {});
  await sync.refresh();
  assert.deepEqual(sync.status.get(), { state: "saved", error: "", unsaved: false });

  const release = Promise.withResolvers();
  gate.current = release.promise;
  sync.edit([{ ...shown[0], name: "Ada 2" }]);
  assert.deepEqual([sync.status.get().state, sync.status.get().unsaved], ["pending", true]);
  release.resolve();
  await settled();
  assert.deepEqual(sync.status.get(), { state: "saved", error: "", unsaved: false });

  down = true;
  sync.edit([{ ...shown[0], name: "Ada 3" }]);
  await settled();
  assert.equal(sync.status.get().state, "offline");
  assert.equal(sync.status.get().unsaved, true);
  assert.match(sync.status.get().error, /Offline/);
  sync.edit([{ ...shown[0], name: "Ada 4" }]);
  assert.equal(sync.status.get().unsaved, true);

  // The device copy, as the shell saved it, is what a restart finds.
  const device = { revision: sync.draftRevision(), bots: [{ ...shown[0], name: "Ada 4" }] };
  assert.equal(device.revision, 4);

  // Offline at the restart, the bots cannot be shown, and the status still says what the device holds.
  const offline = createHomeSync(api, () => assert.fail("nothing is shown without a read"), () => {}, device);
  assert.deepEqual(offline.status.get(), { state: "loading", error: "", unsaved: true });
  await offline.refresh();
  assert.equal(offline.status.get().state, "offline");
  assert.equal(offline.status.get().unsaved, true);
  assert.equal(offline.loaded(), false);

  // Online again at the same revision, Skydocked shows the device copy and waits for the person instead of calling it saved.
  down = false;
  let restored = [];
  const back = createHomeSync(api, (bots) => { restored = bots; }, () => {}, device);
  await back.refresh();
  assert.deepEqual(back.status.get(), { state: "unsent", error: "", unsaved: true });
  assert.equal(restored[0].name, "Ada 4");
  assert.equal(remote.bots[0].name, "Ada 2");
  await back.retry();
  assert.deepEqual(back.status.get(), { state: "saved", error: "", unsaved: false });
  assert.equal(remote.bots[0].name, "Ada 4");
});

test("a device copy from an older revision is a conflict that keeps the copy until it is discarded", async () => {
  const remote = profile(9, [{ id: "ada", name: "Ada elsewhere" }]);
  let shown = [];
  const sync = createHomeSync({ homeProfile: () => remote }, (bots) => { shown = bots; }, () => {}, {
    revision: 4, bots: [{ ...ada, name: "Ada here" }],
  });
  await sync.refresh();
  assert.deepEqual([sync.status.get().state, sync.status.get().unsaved], ["conflict", true]);
  assert.equal(shown[0].name, "Ada here");
  assert.match(syncWords(sync.status.get()).note, /have not saved/);
  await sync.refresh(true);
  assert.deepEqual(sync.status.get(), { state: "saved", error: "", unsaved: false });
  assert.equal(shown[0].name, "Ada elsewhere");
});

test("reloading saved bots after an offline restart never uploads the discarded device copy", async () => {
  const remote = profile(9, [{ id: "ada", name: "Ada on the laptop" }]);
  let offline = true;
  const writes = [];
  let shown;
  const sync = createHomeSync({
    homeProfile() {
      if (offline) throw new Error("Offline");
      return remote;
    },
    saveHomeProfile(revision, bots) {
      writes.push({ revision, bots });
      return profile(revision + 1, bots);
    },
  }, (bots) => { shown = bots; }, () => {}, { revision: 4, bots: [{ ...ada, name: "Discard this" }] });
  await sync.refresh();
  await sync.refresh(true);
  assert.equal(sync.status.get().unsaved, true);
  assert.equal(shown, undefined);
  offline = false;
  await sync.refresh(true);
  await settled();
  assert.deepEqual(writes, []);
  assert.equal(shown[0].name, "Ada on the laptop");
  assert.equal(sync.draftRevision(), undefined);
  assert.deepEqual(sync.status.get(), { state: "saved", error: "", unsaved: false });
});
