import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, emit, focus, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({ focus() {} }) });
const { freshBot } = await load("/src/core/mock.ts");
const { parseBot } = await load("/src/core/saved.ts");
const { firstView } = await load("/src/ui/state.ts");

const bot = (id, more) => ({ ...freshBot(id, { name: id, shape: "pebble", color: "blue" }), ...more });
const selection = { provider: "openai", model: "some-model" };
// Older versions marked one Bot as `primary`.
const bots = [bot("gone", { hidden: true }), bot("ada"), bot("bo", { unread: true, selection }), bot("cy", { primary: true })];
const profile = {
  revision: 3,
  bots: bots.map(({ unread: _, ...profile }) => ({ id: profile.id, name: profile.id, instructions: "", selection: profile.selection ?? null, profile })),
  byBot: Object.fromEntries(bots.map(({ id }) => [id, `session-${id}`])),
  botByRoutine: {},
};
const world = { bots, conversations: {}, library: {}, apps: [] };
const sent = [];
const puts = [];
Object.assign(answers, {
  load_documents: () => ({ skydocked: JSON.stringify({ version: 1, value: { world, view: { ...firstView, selected: "bo" } } }) }),
  home_status: () => ({ kind: "home", server: "https://skydocked.test", account: { id: "me", email: "me@example.com" } }),
  home_profile: () => profile,
  home_revision: () => 3,
  save_home_profile: ({ bots }) => { puts.push(bots); return Object.assign(profile, { bots, revision: 3 }); },
  follow: ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 }),
  sync_desktop: ({ desktop }) => void sent.push(desktop),
});

const { core, currentBot, start } = await load("/src/ui/session.ts");
const { deleteBot, selectBot } = await load("/src/ui/actions.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const unread = (id) => sent.at(-1).bots.find((bot) => bot.id === id).unread;
const one = (id) => core.snapshot().bots.find((bot) => bot.id === id);

test("Skydocked Home starts on the last Bot, which stays unread until somebody sees the window", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  await runMainWindow(start());
  await settled();
  assert.equal(currentBot().id, "bo");
  assert.equal(unread("bo"), true);
  await focus(true);
  assert.equal(unread("bo"), false);
});

test("a profile with an old default Bot keeps it pinned, and reading it writes nothing", () => {
  assert.deepEqual(core.snapshot().bots.map(({ id }) => id), ["gone", "ada", "bo", "cy"]);
  assert.equal(one("cy").pinned, true);
  assert.equal("primary" in one("cy"), false);
  assert.deepEqual(one("bo").selection, selection);
  assert.deepEqual(puts, []);
});

test("the old default Bot can be unpinned, also for the other devices", async () => {
  core.updateBot({ botId: "cy", patch: { pinned: false } });
  await settled();
  const saved = puts.at(-1).find(({ id }) => id === "cy").profile;
  assert.equal(Boolean(saved.pinned || saved.primary), false);
  assert.equal(Boolean(parseBot(saved).pinned), false);
});

test("closing the window keeps the Bot, and a new answer stays unread until the window is back", async () => {
  selectBot("ada");
  core.updateBot({ botId: "ada", patch: { unread: true } });
  await emit("main-hidden", null); // The window still has the focus here.
  await focus(false);
  assert.equal(currentBot().id, "ada");
  assert.equal(unread("ada"), true);
  await focus(true);
  assert.equal(unread("ada"), false);
});

test("closing the window leaves an archived Bot for the first one in sight", async () => {
  selectBot("gone");
  await emit("main-hidden", null);
  assert.equal(currentBot().id, "ada");
});

test("deleting the open Bot opens the first one in sight", async () => {
  selectBot("cy");
  await deleteBot("cy");
  await settled();
  assert.equal(currentBot().id, "ada");
});

test("the last Bot in sight cannot be deleted", async () => {
  await deleteBot("bo");
  await settled();
  await deleteBot("ada");
  await settled();
  assert.ok(one("ada"));
  assert.match(overlays.get().toast.text, /at least one Bot/i);
  await deleteBot("gone");
  await settled();
  assert.deepEqual(core.snapshot().bots.map(({ id }) => id), ["ada"], "an archived Bot can go");
  core.updateBot({ botId: "ada", patch: { hidden: true, pinned: false } });
  assert.equal(one("ada").hidden, false, "a late Undo or menu cannot archive it");
});
