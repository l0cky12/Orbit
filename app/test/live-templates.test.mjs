import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";
import templates from "../src/core/templates.json" with { type: "json" };

const record = { ...templates[1], schemaVersion: 1, id: "after-release", name: "Published later", version: 2 };
const link = "skydocked-bot://install/after-release/2";

test("a new catalog bot installs once after restart, keeps edits and opens offline", async () => {
  openWindow("");
  Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
  const code = crypto.randomUUID();
  const address = link + "?from=" + code;
  const saved = { code, profile: "local", expires: Date.now() + 60_000 };
  answers.load_documents = () => ({ "template-return": JSON.stringify(saved) });
  answers["plugin:deep-link|get_current"] = () => [address];
  const requests = [];
  answers.download_bot_template = (args) => {
    requests.push(args);
    return record;
  };
  const { start, core, currentBot, uiStorage } = await load("/src/ui/session.ts");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  const { watchTemplates, openTemplates } = await load("/src/native/templates.ts");
  await start();
  const count = core.snapshot().bots.length;
  await watchTemplates();
  assert.deepEqual(requests, [{ id: record.id }]);
  const added = currentBot();
  assert.equal(added.templateId, record.id);
  assert.equal(added.instructions, record.instructions);
  assert.deepEqual(added.suggestions, record.suggestions);
  assert.equal(added.apps, undefined);
  assert.deepEqual(added.routines, []);
  assert.equal(uiStorage().getItem("template-return"), null);
  core.updateBot({ botId: added.id, patch: { instructions: "Keep this" } });
  const follow = (url) => emit("deep-link://new-url", [url]);
  await follow(link.replace("/2", "/3"));
  assert.equal(requests.length, 1);
  assert.equal(currentBot().instructions, "Keep this");
  assert.equal(core.snapshot().bots.length, count + 1);
  await core.deleteBot(added.id);

  for (const url of [link + "?from=x", link + "?instructions=x", link + "#x", link + "/x", link.replace("after-release", "../other"), link + "0".repeat(20)]) {
    await follow(url);
  }
  assert.equal(requests.length, 1);
  let catalog;
  window.open = (url) => { catalog = new URL(url); };
  openTemplates();
  const retry = link + "?" + catalog.hash.slice(1);
  answers.download_bot_template = () => { throw new Error("offline"); };
  await follow(retry);
  assert.match(overlays.get().toast.text, /offline/);
  for (const patch of [
    { id: "wrong" }, { version: 3 }, { schemaVersion: 2 }, { name: " " }, { instructions: "x".repeat(4001) },
    { about: null }, { color: "unknown" }, { shape: "other" }, { suggestions: [{ icon: "unknown", label: "Test" }] },
    { apps: { gmail: true } }, { routines: [{}] }, { permissions: ["write"] },
  ]) {
    answers.download_bot_template = () => ({ ...record, ...patch });
    await follow(retry);
    assert.equal(core.snapshot().bots.length, count);
    assert.match(overlays.get().toast.text, /catalog/);
  }
  assert.ok(uiStorage().getItem("template-return"));
  const pending = Promise.withResolvers();
  let calls = 0;
  answers.download_bot_template = () => { calls++; return pending.promise; };
  await Promise.all([follow(link), follow(retry), follow(link + "?from=" + crypto.randomUUID())]);
  pending.resolve(record);
  await settled();
  assert.equal(calls, 1);
  assert.equal(core.snapshot().bots.length, count + 1);
  assert.equal(currentBot().templateId, record.id);
  assert.equal(overlays.get().dialogs.length, 0);

  const revised = { ...templates[0], schemaVersion: 1, version: templates[0].version + 1, instructions: "Revised today" };
  answers.download_bot_template = () => revised;
  const revisedLink = "skydocked-bot://install/" + revised.id + "/" + revised.version;
  await follow(revisedLink);
  assert.equal(overlays.get().dialogs.at(-1).title, "Add Dr. Eggbot?");
  assert.equal(core.snapshot().bots.length, count + 1);
  overlays.set({ dialogs: [] });
  openTemplates();
  await follow(revisedLink.replace("skydocked-bot:", "orbit-bot:") + "?" + catalog.hash.slice(1));
  assert.equal(currentBot().instructions, "Revised today");
});
