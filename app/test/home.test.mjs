import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, focus, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });

const legacy = { id: "ada", name: "Ada", instructions: "Plan the week", selection: null, profile: null };
function profile(revision, bots) {
  return { revision, bots, byBot: Object.fromEntries(bots.map(({ id }) => [id, "session-" + id])), botByRoutine: {} };
}
let remote = profile(7, [legacy]);
const writes = [];
const follows = new Map();
const unsafe = [];
let cached;
let listing;
let blockWrite;
let queued = false;
Object.assign(answers, {
  home_status: () => ({ kind: "home", server: "https://skydocked.test", account: { id: "me", email: "me@example.com" } }),
  home_profile: () => remote,
  home_revision: () => remote.revision,
  chat_follow_ups: ({ botId, action }) => {
    assert.equal(action.kind, "read");
    return { sessionId: "session-" + botId, paused: true, messages: queued ? [{ id: "next", text: "Count seats" }] : [] };
  },
  save_home_profile: async ({ revision, bots }) => {
    writes.push({ revision, bots });
    await blockWrite;
    if (revision !== remote.revision) throw "Bots changed on another device.";
    if (queued) throw "Resume or cancel queued messages in the original chat before removing its Bot.";
    return remote = profile(revision + 1, bots);
  },
  save_document: ({ key, text }) => { if (key === "skydocked") cached = JSON.parse(text).value; },
  follow: ({ botId, updates }) => {
    const emit = channel(updates);
    follows.set(botId, emit);
    emit({ kind: "opening", lastSeq: 0 });
  },
  follow_routines: ({ updates }) => { listing = channel(updates); },
  multi_agent: ({ action }) => { if (action.kind === "syncAgents") unsafe.push(action); },
  reset_conversations: () => unsafe.push("reset"),
  forget_bot: () => unsafe.push("forget"),
});

const { createHomeSync } = await load("/src/native/home.ts");
const { core, home, start, view } = await load("/src/ui/session.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { deleteBot, writeMessage } = await load("/src/ui/actions.ts");

test("a fresh installation opens the existing home, including bots without desktop metadata", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  await start();
  await runMainWindow();
  await settled();
  assert.deepEqual(core.snapshot().bots.map(({ name }) => name), ["Ada"]);
  assert.equal(view.get().selected, "ada");
  assert.deepEqual([...follows.keys()], ["ada"]);
  assert.equal(writes.length, 0);
  assert.deepEqual(unsafe, []);
  assert.equal(home.status.get().state, "saved");

  writeMessage("ada", "private draft");
  core.updateBot({ botId: "ada", patch: { unread: true, apps: { Calendar: true } } });
  follows.get("ada")({ kind: "events", events: [
    { kind: "turn_started", seq: 1, at: new Date().toISOString(), text: "private message", turnId: "hello" },
  ] });
  listing({ routines: [{ id: "wake", title: "Wake up", botId: "ada", schedule: { kind: "interval", everySeconds: 3600 }, paused: false }], runs: [] });
  await settled();
  assert.equal(core.snapshot().bots[0].routines.length, 1);
  deleteBot("ada");
  assert.equal(core.snapshot().bots[0].id, "ada");
  assert.equal(writes.length, 0);
  assert.equal(cached.view.drafts.ada, "private draft");

  const gate = Promise.withResolvers();
  blockWrite = gate.promise;
  const id = core.createBot({ name: "Jo", color: "purple", shape: "crest" });
  core.updateBot({ botId: id, patch: { name: "Josephine" } });
  assert.equal(home.status.get().state, "pending");
  assert.equal(follows.has(id), false);
  assert.equal(writes.length, 1);
  gate.resolve();
  await settled();
  assert.equal(follows.has(id), true);
  assert.deepEqual(writes.map(({ revision }) => revision), [7, 8]);
  assert.deepEqual(remote.bots.map(({ name }) => name), ["Ada", "Josephine"]);
  assert.doesNotMatch(JSON.stringify(writes), /private|Calendar|Wake up|unread|chief-of-staff/);
  assert.equal(cached.draftRevision, undefined);

  queued = true;
  await deleteBot(id);
  await settled();
  assert.deepEqual(core.snapshot().bots.map(({ name }) => name), ["Ada", "Josephine"]);
  assert.equal(home.status.get().state, "saved");
  assert.equal(cached.draftRevision, undefined);
  const { overlays } = await load("/src/ui/overlay-state.ts");
  assert.equal(overlays.get().dialogs.at(-1).title, "Josephine has queued messages");
  overlays.set({ dialogs: [] });
  queued = false;
  const removing = Promise.withResolvers();
  blockWrite = removing.promise;
  const pendingDelete = deleteBot(id);
  assert.equal(core.snapshot().bots.some((bot) => bot.id === id), true);
  core.updateBot({ botId: "ada", patch: { name: "Ada while waiting" } });
  removing.resolve();
  await pendingDelete;
  core.reset();
  await settled();
  assert.deepEqual(remote.bots.map(({ id }) => id), ["ada"]);
  assert.equal(remote.bots[0].name, "Ada while waiting");
  assert.deepEqual(unsafe, []);

  assert.equal(remote.revision, 11);
  remote = profile(12, [{ ...legacy, name: "Ada on laptop" }]);
  core.updateBot({ botId: "ada", patch: { name: "Ada on desktop" } });
  await settled();
  assert.equal(home.status.get().state, "conflict");
  const count = writes.length;
  t.mock.timers.tick(15_000);
  await focus(true);
  assert.equal(writes.length, count);
  assert.equal(remote.bots[0].name, "Ada on laptop");
  assert.equal(core.snapshot().bots[0].name, "Ada on desktop");
  assert.equal(cached.world.bots[0].name, "Ada on desktop");
  assert.equal(cached.draftRevision, 11);
  const restored = createHomeSync({ homeProfile: () => remote }, () => {}, () => {}, {
    revision: cached.draftRevision, bots: cached.world.bots,
  });
  await restored.refresh();
  assert.equal(restored.status.get().state, "conflict");
  assert.equal(restored.draftRevision(), 11);
  await home.refresh(true);
  await settled();
  assert.equal(core.snapshot().bots[0].name, "Ada on laptop");
  assert.equal(core.snapshot().bots[0].routines[0].id, "wake");
  assert.equal(view.get().drafts.ada, "private draft");
  assert.equal(cached.draftRevision, undefined);
  remote = profile(13, [{ ...legacy, name: "Updated" }]);
  await focus(true);
  assert.equal(core.snapshot().bots[0].name, "Updated");
  remote = profile(14, [{ ...legacy, name: "Updated without refocusing" }]);
  document.hidden = true;
  t.mock.timers.tick(15_000);
  await settled();
  assert.equal(core.snapshot().bots[0].name, "Updated");
  document.hidden = false;
  document.querySelectorAll = () => [{}];
  t.mock.timers.tick(15_000);
  await settled();
  assert.equal(core.snapshot().bots[0].name, "Updated");
  document.querySelectorAll = () => [];
  t.mock.timers.tick(15_000);
  await settled();
  assert.equal(core.snapshot().bots[0].name, "Updated without refocusing");
  assert.equal(view.get().drafts.ada, "private draft");
  assert.equal(writes.length, count);

  remote = profile(15, [...remote.bots, { ...legacy, id: "pip", name: "Pip" }]);
  follows.get("ada")({ kind: "events", events: [
    { kind: "tool_call", seq: 2, at: new Date().toISOString(), tool: "create_bot", callId: "make", input: { name: "Pip" }, access: "safe" },
    { kind: "tool_result", seq: 3, at: new Date().toISOString(), callId: "make", status: "ok", output: "Created" },
  ] });
  await settled();
  assert.equal(follows.has("pip"), true);
  assert.equal(view.get().selected, "ada");
  assert.equal(view.get().drafts.ada, "private draft");
  assert.equal(writes.length, count);
  assert.deepEqual(unsafe, []);
});

test("a queued message cannot hide a stale or unreachable Home profile", async () => {
  for (const state of ["conflict", "offline", "saved"]) {
    const rejection = state === "offline" ? "Offline" : "Bots changed on another device.";
    const sync = createHomeSync({
      homeProfile: async () => profile(4, [legacy]),
      homeRevision: async () => {
        if (state === "offline") throw new Error("Offline");
        return state === "conflict" ? 5 : 4;
      },
      chatFollowUps: async () => ({ sessionId: "session-ada", paused: true, messages: [{ id: "next", text: "Count seats" }] }),
      saveHomeProfile: async () => { throw new Error(rejection); },
    }, () => {}, () => {});
    await sync.refresh();
    let removed = false;
    const attempt = sync.removeBot("ada", () => { removed = true; });
    // Home can also refuse a still-active turn with a 409 at the same revision.
    await assert.rejects(attempt, state === "saved" ? { kind: "queued", message: "ada" } : { message: rejection });
    assert.equal(sync.status.get().state, state);
    assert.equal(removed, false);
    assert.equal(sync.knows("ada"), true);
  }
});

test("an offline revision check after a refused removal lets the owner retry edits without removing the Bot", async () => {
  const calls = [];
  let bots;
  const sync = createHomeSync({
    homeProfile: async () => profile(4, [legacy]),
    homeRevision: async () => { throw new Error("Offline"); },
    chatFollowUps: async () => assert.fail("cannot check a chat until the revision is known"),
    saveHomeProfile: async (revision, next) => {
      calls.push([revision, next.map((bot) => bot.name)]);
      if (!next.length) throw new Error("Your bots changed on another device.");
      return profile(revision + 1, next);
    },
  }, (loaded) => { bots = loaded; }, () => {});
  await sync.refresh();
  await assert.rejects(sync.removeBot("ada", () => assert.fail("removed a Bot while offline")), /Offline/);
  assert.equal(sync.status.get().state, "offline");
  assert.equal(sync.knows("ada"), true);
  sync.edit([{ ...bots[0], name: "Still here" }]);
  assert.equal(sync.status.get().unsaved, true);
  await sync.retry();
  assert.deepEqual(calls, [[4, []], [4, ["Still here"]]]);
  assert.equal(sync.status.get().state, "saved");
  assert.equal(sync.status.get().unsaved, false);
});

test("a busy Home Bot with no queued messages leaves subsequent edits free to save", async () => {
  const calls = [];
  let bots;
  const sync = createHomeSync({
    homeProfile: async () => profile(4, [legacy]),
    homeRevision: async () => 4,
    chatFollowUps: async () => ({ sessionId: "session-ada", paused: false, messages: [] }),
    saveHomeProfile: async (revision, next) => {
      calls.push([revision, next.map((bot) => bot.name)]);
      if (!next.length) throw new Error("Your bots changed on another device.");
      return profile(revision + 1, next);
    },
  }, (loaded) => { bots = loaded; }, () => {});
  await sync.refresh();
  await assert.rejects(sync.removeBot("ada", () => assert.fail("removed a busy Bot")), /current work.*routines/);
  assert.equal(sync.status.get().state, "saved");
  sync.edit([{ ...bots[0], name: "New name" }]);
  await settled();
  assert.deepEqual(calls, [[4, []], [4, ["New name"]]]);
  assert.equal(sync.status.get().unsaved, false);
});

test("joining an empty Home leaves it available for a move until someone creates a bot", async () => {
  for (const revision of [0, 4]) {
    const updates = [];
    let shown;
    const sync = createHomeSync({
      homeProfile: () => profile(revision, []),
      saveHomeProfile: (base, bots) => {
        updates.push(base);
        return profile(base + 1, bots);
      },
    }, (bots) => { shown = bots; }, () => {});
    await sync.refresh();
    assert.deepEqual(updates, []);
    assert.deepEqual(shown, []);
    const { freshBot } = await load("/src/core/mock.ts");
    sync.edit([freshBot("pip", { name: "Pip", shape: "bean", color: "blue" })]);
    await settled();
    assert.deepEqual(updates, [revision]);
  }
});

test("a failed read publishes nothing and a failed write waits for an explicit retry", async () => {
  let down = true;
  let attempts = 0;
  let shown;
  const sync = createHomeSync({
    homeProfile() {
      if (down) throw new Error("Offline");
      return profile(1, [legacy]);
    },
    saveHomeProfile(base, bots) {
      attempts++;
      if (down) throw new Error("Offline");
      return profile(base + 1, bots);
    },
  }, (bots) => { shown = bots; }, () => {});
  await sync.refresh();
  assert.equal(sync.status.get().state, "offline");
  sync.edit([{ ...legacy, name: "Local default" }]);
  assert.equal(attempts, 0);
  down = false;
  await sync.retry();
  down = true;
  sync.edit([{ ...shown[0], name: "Draft" }]);
  await settled();
  sync.edit([{ ...shown[0], name: "Later draft" }]);
  await sync.refresh();
  assert.equal(sync.status.get().state, "offline");
  assert.equal(sync.draftRevision(), 1);
  assert.equal(attempts, 1);
  down = false;
  await sync.retry();
  assert.equal(sync.status.get().state, "saved");
  assert.equal(sync.draftRevision(), undefined);
  assert.equal(attempts, 2);
});
