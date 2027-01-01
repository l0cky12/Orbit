import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/?freeze");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.window = globalThis;
const dialogs = [];
globalThis.document = { querySelectorAll: () => dialogs };

const { view } = await load("/src/ui/session.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");
const { settingsPages } = await load("/src/components/dialogs/settings.tsx");
const { openPreset } = await load("/src/components/connectors/ConnectorForm.tsx");
const { client } = await load("/src/components/connectors/client.ts");
const { connectorNow } = await load("/src/components/connectors/state.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { coalescePoll } = await load("/src/ui/polled.ts");

test("General keeps older preferences readable without offering an untranslated display language", () => {
  const older = parseView({ ...firstView, prefs: { ...firstView.prefs, language: "Français" } });
  view.set({ prefs: older.prefs });
  const general = settingsPages.find(({ id }) => id === "general");
  const html = renderToStaticMarkup(createElement(general.Content));
  assert.match(html, /data-pick="theme"/);
  assert.doesNotMatch(html, /data-pick="language"|Français/);
});

test("choosing a fact category does not submit the fact", () => {
  const memory = settingsPages.find(({ id }) => id === "memory");
  const html = renderToStaticMarkup(createElement(memory.Content));
  assert.match(html, /<button type="button"[^>]*data-pick="memory-category"/);
});

test("a delayed preset addition refreshes Apps without covering another dialog or starting sign-in", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  const added = { name: "github", server: { type: "http", auth: { type: "oauth" } } };
  t.mock.method(client, "add", () => pending.promise);
  t.mock.method(client, "overview", async () => ({ connectors: [added], presets: [] }));
  const login = t.mock.method(client, "startLogin", async () => added);
  openPreset({ id: "github", fields: [] });
  const other = {};
  dialogs.push(other);
  pending.resolve(added);
  await new Promise(setImmediate);
  assert.equal(connectorNow("github"), added);
  assert.equal(overlays.get().dialogs.length, 0);
  assert.equal(overlays.get().toast.host, other);
  assert.match(overlays.get().toast.text, /github/);
  assert.equal(login.mock.callCount(), 0);
});

test("poll ticks coalesce only until the current refresh settles", async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  const poll = coalescePoll(() => {
    calls++;
    return pending.promise;
  });
  poll();
  poll();
  assert.equal(calls, 1);
  pending.resolve();
  await new Promise(setImmediate);
  poll();
  assert.equal(calls, 2);
});
