import assert from "node:assert/strict";
import { test } from "node:test";
import templates from "../src/core/templates.json" with { type: "json" };
import { answers, emit, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });

let remote = { revision: 1, bots: [{ id: "ada", name: "Ada", instructions: "", selection: null, profile: null }], byBot: { ada: "session-ada" }, botByRoutine: {} };
let blockWrite;
Object.assign(answers, {
  home_status: () => ({ kind: "home", server: "https://skydocked.test", account: { id: "me", email: "me@example.com" } }),
  home_profile: () => remote,
  home_revision: () => remote.revision,
  save_home_profile: async ({ revision, bots }) => {
    await blockWrite;
    return remote = { ...remote, revision: revision + 1, bots, byBot: Object.fromEntries(bots.map(({ id }) => [id, "session-" + id])) };
  },
});

const { core, home, start } = await load("/src/ui/session.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { openTemplates, watchTemplates } = await load("/src/native/templates.ts");

const eggbot = templates.find(({ id }) => id === "dr-eggbot");

test("Skydocked Home asks for direct links, waits for sync and accepts returns to the same account", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let catalog;
  window.open = (url) => { catalog = new URL(url); };
  await start();
  await runMainWindow();
  await settled();
  await watchTemplates();
  const link = `skydocked-bot://install/dr-eggbot/${eggbot.version}`;
  await emit("deep-link://new-url", [link]);
  assert.deepEqual(core.snapshot().bots.map(({ name }) => name), ["Ada"]);
  const dialog = overlays.get().dialogs.at(-1);
  assert.equal(dialog.title, "Add Dr. Eggbot to Skydocked Home?");

  overlays.set({ dialogs: [] });
  openTemplates();
  const returnLink = link + "?" + catalog.hash.slice(1);
  let release;
  blockWrite = new Promise((resolve) => { release = resolve; });
  core.updateBot({ botId: "ada", patch: { name: "Ada B" } });
  assert.notEqual(home.status.get().state, "saved");
  await emit("deep-link://new-url", [returnLink]);
  assert.match(overlays.get().toast.text, /Wait for Skydocked Home/);
  assert.equal(core.snapshot().bots.length, 1);

  release();
  await settled();
  await emit("deep-link://new-url", [returnLink]);
  assert.equal(overlays.get().dialogs.length, 0);
  await settled();
  assert.equal(remote.bots.find(({ name }) => name === "Dr. Eggbot").profile.templateId, "dr-eggbot");
});
