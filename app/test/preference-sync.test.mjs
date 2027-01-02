import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { preferenceSync } = await load("/src/native/preference-sync.ts");
const initial = { theme: "light", density: "compact", accent: "Blue", spelling: true, wordWrap: true };
function device(server) {
  const docs = new Map();
  const state = { local: { ...initial }, key: "owner", session: "one", offline: false, loseReply: false };
  const api = {
    async syncStatus() { return state.session ? { key: state.key, session: state.session } : null; },
    async sync(session, write) {
      assert.equal(session, state.session);
      if (state.offline) throw "offline";
      if (write) {
        assert.equal(write.revision, server.revision);
        Object.assign(server, { revision: server.revision + 1, appearance: write.appearance });
        if (state.loseReply) throw "offline";
      }
      return structuredClone(server);
    },
    async disconnectSync() { state.session = null; },
  };
  const start = () => preferenceSync({
    api, read: () => state.local, apply: (value) => { state.local = value; },
    save: async () => true, checkpoint: (key) => docs.get(key),
    persist: async (key, value) => { docs.set(key, value); return true; },
  });
  return { state, start, api, docs };
}

async function seed(sync) {
  await sync.connect();
  assert.equal(sync.status.get().phase, "confirm");
  await sync.resolve("local");
}

test("two devices merge offline edits, recover a lost acknowledgement and respect deletions after restart", async () => {
  const server = { revision: 0, appearance: null };
  const a = device(server), b = device(server);
  const first = a.start(), second = b.start();
  await seed(first);
  assert.deepEqual(server.appearance, initial);
  await second.connect();
  a.state.offline = b.state.offline = true;
  a.state.local = { ...initial, accent: "Amber" };
  b.state.local = { ...initial, theme: "dark" };
  await first.refresh();
  await second.refresh();
  assert.equal(first.status.get().phase, "pending");
  a.state.offline = b.state.offline = false;
  a.state.loseReply = true;
  await first.refresh();
  await second.refresh();
  const restarted = a.start();
  await restarted.connect();
  assert.deepEqual(a.state.local, { ...initial, theme: "dark", accent: "Amber" });
  assert.deepEqual(b.state.local, a.state.local);
  assert.equal(server.revision, 3);
  server.appearance = null;
  server.revision++;
  await restarted.refresh();
  assert.equal(restarted.status.get().phase, "deleted");
  assert.equal(server.appearance, null);
});

test("overlapping edits require a decision tied to the inspected revision, switching accounts requires consent", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start } = device(server);
  const sync = start();
  await seed(sync);
  server.appearance = { ...initial, accent: "Pink" };
  server.revision++;
  state.local = { ...initial, accent: "Green", spelling: false };
  await sync.refresh();
  assert.equal(sync.status.get().phase, "conflict");
  server.appearance.accent = "Orange";
  server.revision++;
  await sync.resolve("local");
  assert.equal(server.appearance.accent, "Orange");
  assert.equal(sync.status.get().phase, "conflict");
  await sync.resolve("remote");
  assert.equal(state.local.accent, "Orange");
  assert.equal(server.appearance.spelling, false);
  await sync.disconnect();
  state.key = "another";
  state.session = "two";
  server.appearance = null;
  server.revision = 0;
  await sync.connect();
  assert.equal(server.appearance, null);
  assert.equal(sync.status.get().phase, "confirm");
});

test("a late response cannot apply settings after disconnect", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start, api } = device(server);
  const sync = start();
  await seed(sync);
  const reply = Promise.withResolvers();
  api.sync = () => reply.promise;
  const pending = sync.refresh();
  await sync.disconnect();
  reply.resolve({ revision: 2, appearance: { ...initial, theme: "dark" } });
  await pending;
  assert.equal(sync.status.get().phase, "disconnected");
  assert.deepEqual(state.local, initial);
});

test("reverting an edit during a write survives a lost reply and restart", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start, api } = device(server);
  const sync = start();
  await seed(sync);
  const send = api.sync;
  api.sync = (session, write) => {
    if (write) state.local = { ...initial };
    return send(session, write);
  };
  state.local = { ...initial, theme: "dark" };
  state.loseReply = true;
  await sync.refresh();
  assert.equal(server.appearance.theme, "dark");
  state.loseReply = false;
  await start().connect();
  assert.equal(state.local.theme, "light");
  assert.equal(server.appearance.theme, "light");
});

test("switching accounts during an unacknowledged initial upload never republishes it", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start } = device(server);
  state.loseReply = true;
  await seed(start());
  state.loseReply = false;
  state.key = "second";
  state.session = "two";
  server.revision = 0;
  server.appearance = null;
  await start().connect();
  assert.equal(server.appearance, null);
});

test("restoring an older server snapshot requires a new decision", async () => {
  const server = { revision: 4, appearance: initial };
  const { start, state } = device(server);
  const sync = start();
  await sync.connect();
  server.revision = 2;
  server.appearance = { ...initial, theme: "dark" };
  await sync.refresh();
  assert.equal(sync.status.get().phase, "restored");
  assert.deepEqual(state.local, initial);
  await sync.resolve("remote");
  assert.equal(state.local.theme, "dark");
  assert.equal(sync.status.get().phase, "current");
});

test("a lost reply cannot cause a device to overwrite another device's later undo", async () => {
  const server = { revision: 0, appearance: null };
  const a = device(server), b = device(server);
  const first = a.start(), second = b.start();
  await seed(first);
  await second.connect();
  a.state.local = { ...initial, theme: "dark" };
  a.state.loseReply = true;
  await first.refresh();
  await second.refresh();
  assert.equal(b.state.local.theme, "dark");
  b.state.local = initial;
  await second.refresh();
  a.state.loseReply = false;
  const restart = a.start();
  await restart.connect();
  assert.equal(server.revision, 3);
  assert.equal(server.appearance.theme, "light");
  assert.equal(restart.status.get().phase, "conflict");
});

test("an undo survives two outages on opposite sides of a PUT", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start, api } = device(server);
  const sync = start();
  await seed(sync);
  state.local = { ...initial, theme: "dark" };
  state.loseReply = true;
  await sync.refresh();
  state.loseReply = false;
  state.local = initial;
  const send = api.sync;
  api.sync = (session, write) => write ? Promise.reject("offline") : send(session);
  await sync.refresh();
  api.sync = send;
  await start().connect();
  assert.equal(state.local.theme, "light");
  assert.equal(server.appearance.theme, "light");
});

for (const damaged of ["", "{"]) {
  test("a damaged checkpoint is backed up before reconnecting to an empty account " + JSON.stringify(damaged), async () => {
    const server = { revision: 0, appearance: null };
    const { docs, state, start } = device(server);
    await seed(start());
    state.key = "second";
    docs.set("home-preferences", damaged);
    server.revision = 0;
    server.appearance = null;
    await start().connect();
    const restarted = start();
    await restarted.connect();
    assert.equal(restarted.status.get().phase, "confirm");
    assert.equal(server.appearance, null);
    assert.equal(docs.get("home-preferences.unreadable"), damaged);
    await restarted.resolve("local");
    assert.deepEqual(server.appearance, initial);
  });
}

test("retrying a mixed merge does not send a stale copy of a peer's edit", async () => {
  const server = { revision: 0, appearance: null };
  const { state, start, api } = device(server);
  const sync = start();
  await seed(sync);
  state.local = { ...initial, theme: "dark" };
  server.appearance = { ...initial, accent: "Green" };
  server.revision++;
  const send = api.sync;
  api.sync = (session, write) => write ? Promise.reject("offline") : send(session);
  await sync.refresh();
  api.sync = send;
  server.appearance.accent = "Pink";
  server.revision++;
  await start().connect();
  assert.deepEqual(state.local, { ...initial, theme: "dark", accent: "Pink" });
  assert.deepEqual(server.appearance, state.local);
});

test("a manual sync waits for the new response even if the last result was current", async () => {
  const server = { revision: 1, appearance: initial };
  const { api, start } = device(server);
  const sync = start();
  await sync.connect();
  const reply = Promise.withResolvers();
  api.sync = () => reply.promise;
  const check = sync.refresh();
  assert.equal(sync.status.get().phase, "syncing");
  reply.resolve(server);
  await check;
  assert.equal(sync.status.get().phase, "current");
});

test("a lost checkpoint never grants permission to seed another account", async () => {
  const server = { revision: 1, appearance: initial };
  const { docs, state, start } = device(server);
  await start().connect();
  docs.delete("home-preferences");
  state.key = "other";
  server.revision = 0;
  server.appearance = null;
  const next = start();
  await next.connect();
  assert.equal(server.appearance, null);
  assert.equal(next.status.get().phase, "confirm");
});

for (const choice of ["remote", "local"]) {
  test("a rejected mixed upload cannot reuse a " + choice + " decision for a peer's new edit", async () => {
    const server = { revision: 0, appearance: null };
    const { state, start, api } = device(server);
    const sync = start();
    await seed(sync);
    state.local = { ...initial, accent: "Pink", spelling: false };
    server.appearance = { ...initial, accent: "Orange" };
    server.revision++;
    await sync.refresh();
    assert.equal(sync.status.get().phase, "conflict");
    const send = api.sync;
    api.sync = async (session, write) => {
      if (!write) return send(session);
      server.appearance = { ...initial, accent: "Green" };
      server.revision++;
      throw "conflict";
    };
    await sync.resolve(choice);
    api.sync = send;
    const restarted = start();
    await restarted.connect();
    assert.equal(restarted.status.get().phase, "conflict");
    assert.deepEqual(state.local, { ...initial, accent: "Pink", spelling: false });
    assert.deepEqual(server.appearance, { ...initial, accent: "Green" });
    await restarted.resolve("local");
    assert.deepEqual(server.appearance, { ...initial, accent: "Pink", spelling: false });
    assert.equal(restarted.status.get().phase, "current");
  });
}
