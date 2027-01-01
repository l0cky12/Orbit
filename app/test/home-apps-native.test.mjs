import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

const answers = {
  load_documents: {},
  home_status: { kind: "local" },
  desktop_status: { agentd: { state: "connected", url: "http://127.0.0.1" } },
  list_skills: { skills: [], broken: [], obsidian: false },
};
const refusedByOlderHome = ["connector_overview", "google_overview", "slack_overview", "set_obsidian_skills"];
const refused = [];

globalThis.location = new URL("http://skydocked.test/");
globalThis.isTauri = true;
globalThis.window = globalThis;
globalThis.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
  transformCallback: () => 1,
  async invoke(command) {
    if (refusedByOlderHome.includes(command)) {
      refused.push(command);
      throw { kind: "missing", message: "No such Home endpoint." };
    }
    return answers[command] ?? null;
  },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = setImmediate;
globalThis.document = { body: {}, querySelectorAll: () => [], getElementById: () => ({}), addEventListener() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { ConnectorsPage } = await load("/src/components/connectors/ConnectorsPage.tsx");
const { change } = await load("/src/components/connectors/state.ts");
const { changeGoogle } = await load("/src/components/connectors/google/state.ts");
const { changeSlack } = await load("/src/components/connectors/slack/state.ts");
const { skills } = await load("/src/ui/skills.ts");

test("the desktop app shows one message for an older Home, also after it refuses Obsidian", async () => {
  await Promise.all([change(async () => {}), changeGoogle(async () => {}), changeSlack(async () => {}), skills.load()]);
  await skills.setObsidian(true);
  assert.deepEqual(refused.toSorted(), refusedByOlderHome.toSorted());
  const html = renderToStaticMarkup(createElement(ConnectorsPage, { initial: "All" }));
  const alerts = [...html.matchAll(/role="alert">(.*?)<\/p>/g)].map(([, text]) => text);
  assert.deepEqual(alerts, ["This Home runs an older version of Skydocked. Update it to connect apps."]);
});
