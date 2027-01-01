import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";
import templates from "../src/core/templates.json" with { type: "json" };

const eggbot = templates.find(({ id }) => id === "dr-eggbot");

test("a saved return survives a restart, expires and stays in its original profile", async () => {
  openWindow("");
  Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
  const code = crypto.randomUUID();
  const address = `skydocked-bot://install/dr-eggbot/${eggbot.version}?from=${code}`;
  const key = "template-return";
  const saved = { code, profile: "local", expires: Date.now() + 60_000 };
  answers.load_documents = () => ({ [key]: JSON.stringify(saved) });
  answers["plugin:deep-link|get_current"] = () => [address];
  const { start, core, currentBot, uiStorage } = await load("/src/ui/session.ts");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  const { watchTemplates } = await load("/src/native/templates.ts");
  await start();
  await watchTemplates();
  assert.equal(currentBot().templateId, eggbot.id);
  assert.equal(overlays.get().dialogs.length, 0);
  assert.equal(uiStorage().getItem(key), null);
  await core.deleteBot(currentBot().id);
  for (const pending of [{ ...saved, expires: Date.now() - 1 }, { ...saved, profile: "other" }, null]) {
    uiStorage().setItem(key, JSON.stringify(pending));
    await emit("deep-link://new-url", [address]);
    assert.equal(overlays.get().dialogs.at(-1).title, "Add Dr. Eggbot?");
    assert.ok(!core.snapshot().bots.some((bot) => bot.templateId === eggbot.id));
    overlays.set({ dialogs: [] });
  }
});
