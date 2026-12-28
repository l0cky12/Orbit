import assert from "node:assert/strict";
import { test } from "node:test";
import eggbot from "../src/core/templates/dr-eggbot.json" with { type: "json" };
import { answers, emit, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });

let remote = { revision: 1, bots: [{ id: "ada", name: "Ada", instructions: "", selection: null, profile: null }], byBot: { ada: "session-ada" }, botByRoutine: {} };
let blockWrite;
Object.assign(answers, {
  home_status: () => ({ kind: "home", server: "https://orbit.test", account: { id: "me", email: "me@example.com" } }),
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

test("Orbit Home confirms a template even when the catalog was opened from Orbit, and waits for a sync", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let catalog;
  window.open = (url) => { catalog = new URL(url); };
  await start();
  await runMainWindow();
  await settled();
  await watchTemplates();
  openTemplates();
  await emit("deep-link://new-url", [`orbit-bot://install/dr-eggbot/${eggbot.version}?${catalog.hash.slice(1)}`]);
  assert.deepEqual(core.snapshot().bots.map(({ name }) => name), ["Ada"]);
  const dialog = overlays.get().dialogs.at(-1);
  assert.equal(dialog.title, "Add Dr. Eggbot to Orbit Home?");

  const { onSubmit } = dialog.body.props;
  let release;
  blockWrite = new Promise((resolve) => { release = resolve; });
  core.updateBot({ botId: "ada", patch: { name: "Ada B" } });
  assert.notEqual(home.status.get().state, "saved");
  onSubmit();
  assert.match(overlays.get().toast.text, /Wait for Orbit Home/);
  assert.equal(core.snapshot().bots.length, 1);

  release();
  await settled();
  onSubmit();
  await settled();
  assert.equal(remote.bots.find(({ name }) => name === "Dr. Eggbot").profile.templateId, "dr-eggbot");
});
