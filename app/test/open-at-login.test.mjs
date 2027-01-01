import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

let entry;
let trouble;
const answers = {
  home_status: () => ({ kind: "local" }),
  load_documents: () => ({}),
  desktop_status: () => ({ agentd: { state: "connecting" }, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null, openAtLogin: entry }),
  set_open_at_login: ({ on }) => {
    if (trouble) throw { kind: "storage", message: trouble };
    entry = on;
  },
};
globalThis.location = new URL("http://skydocked.test/");
globalThis.isTauri = true;
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (run) => setTimeout(run);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.document = { body: {}, querySelectorAll: () => [], getElementById: () => ({}), addEventListener() {} };
globalThis.__TAURI_INTERNALS__ = { transformCallback: () => 1, unregisterCallback() {}, invoke: async (command, args) => answers[command]?.(args) ?? null };

const { desktop, refreshStatus, setOpenAtLogin } = await load("/src/native/desktop.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const shown = () => desktop.get().status.openAtLogin;

beforeEach(async () => {
  entry = false;
  trouble = null;
  await refreshStatus();
});

test("the switch follows the login entry", async () => {
  await setOpenAtLogin(true);
  assert.deepEqual([entry, shown()], [true, true]);
  await setOpenAtLogin(false);
  assert.deepEqual([entry, shown()], [false, false]);
});

test("a change that fails says why and leaves the switch as it was", async () => {
  for (const on of [false, true]) {
    entry = on;
    trouble = `Skydocked cannot change an entry that is ${on}`;
    await setOpenAtLogin(!on);
    assert.deepEqual([entry, shown()], [on, on]);
    assert.equal(overlays.get().toast.text, trouble);
  }
});

test("an entry that was removed outside Skydocked turns the switch off at the next look", async () => {
  await setOpenAtLogin(true);
  entry = false;
  await refreshStatus();
  assert.equal(shown(), false);
});
