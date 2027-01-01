import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, emit, focus, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({ focus() {} }) });
const { freshBot } = await load("/src/core/mock.ts");
const { firstView } = await load("/src/ui/state.ts");

const bot = (id, more) => ({ ...freshBot(id, { name: id, shape: "pebble", color: "blue" }), ...more });
const bots = [bot("ada"), bot("bo", { primary: true, unread: true }), bot("chief-of-staff"), bot("cy", { hidden: true })];
const profile = {
  revision: 3,
  bots: bots.map(({ unread: _, ...profile }) => ({ id: profile.id, name: profile.id, instructions: "", selection: null, profile })),
  byBot: Object.fromEntries(bots.map(({ id }) => [id, `session-${id}`])),
  botByRoutine: {},
};
const world = { bots, conversations: {}, library: {}, apps: [] };
const sent = [];
Object.assign(answers, {
  load_documents: () => ({ skydocked: JSON.stringify({ version: 1, value: { world, view: { ...firstView, selected: "ada" } } }) }),
  home_status: () => ({ kind: "home", server: "https://skydocked.test", account: { id: "me", email: "me@example.com" } }),
  home_profile: () => profile,
  home_revision: () => 3,
  save_home_profile: ({ bots }) => Object.assign(profile, { bots, revision: 3 }),
  follow: ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 }),
  sync_desktop: ({ desktop }) => void sent.push(desktop),
});

const { core, currentBot, start } = await load("/src/ui/session.ts");
const { selectBot } = await load("/src/ui/actions.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { defaultBot } = await load("/src/core/default-bot.ts");
const unread = (id) => sent.at(-1).bots.find((bot) => bot.id === id).unread;

test("Skydocked Home starts on its default Bot, which stays unread until somebody sees the window", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  await runMainWindow(start());
  await settled();
  assert.equal(currentBot().id, "bo");
  assert.equal(unread("bo"), true);
  await focus(true);
  assert.equal(unread("bo"), false);
});

test("closing the window keeps an unread default Bot unread until the window is back", async () => {
  selectBot("ada");
  core.updateBot({ botId: "bo", patch: { unread: true } });
  await emit("main-hidden", null); // The window still has the focus here.
  await focus(false);
  assert.equal(currentBot().id, "bo");
  assert.equal(unread("bo"), true);
  await focus(true);
  assert.equal(unread("bo"), false);
});

test("a new default Bot takes over from the old one, and comes out of the archive", () => {
  core.setDefaultBot("cy");
  const now = core.snapshot().bots;
  assert.deepEqual(now.filter((bot) => bot.primary).map(({ id }) => id), ["cy"]);
  assert.equal(now.find(({ id }) => id === "cy").hidden, false);
  assert.equal(profile.bots.find(({ id }) => id === "cy").profile.primary, true, "other devices of the account learn it");
});

test("without a primary Bot the default is the Chief of Staff, then the first Bot", () => {
  assert.equal(defaultBot([bot("ada"), bot("chief-of-staff")]).id, "chief-of-staff");
  assert.equal(defaultBot([bot("ada"), bot("bo")]).id, "ada");
  assert.equal(defaultBot([]), undefined);
});
