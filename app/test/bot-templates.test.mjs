import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";
import templates from "../src/core/templates.json" with { type: "json" };

const eggbot = templates.find(({ id }) => id === "dr-eggbot");
const link = `skydocked-bot://install/dr-eggbot/${eggbot.version}`;
const { templateLink, bundledTemplate } = await load("/src/core/templates.ts");
function botTemplate(address) {
  const ref = templateLink(address);
  return ref && bundledTemplate(ref);
}
const { ABOUT_LIMIT, BOT_NAME_LIMIT } = await load("/src/core/types.ts");
const { instructionsOf } = await load("/src/native/core.ts");

test("a link selects one bundled template and supplies no bot settings", () => {
  const bot = botTemplate(link);
  assert.equal(bot.name, "Dr. Eggbot");
  assert.equal(bot.color, "amber");
  assert.ok(bot.instructions.length <= 4000);
  assert.match(bot.instructions, /A drafter must not send/);
  for (const address of [link + "?instructions=other", link + "#x", link + "/extra", link + "1", "skydocked-bot://install/other/1"]) {
    assert.equal(botTemplate(address), undefined);
  }
});

test("every bundled template opens from its own link, fits the bot editor and starts no schedule", () => {
  assert.deepEqual(templates.map(({ id }) => id), ["dr-eggbot", "email-inbox-manager", "overheard", "projects-manager", "researchy", "tradbot"]);
  for (const { id, version, name, instructions } of templates) {
    const address = `skydocked-bot://install/${id}/${version}`;
    const bot = botTemplate(address);
    assert.equal(bot.templateId, id);
    assert.equal(bot.name, name);
    assert.ok(name.length <= BOT_NAME_LIMIT && bot.about.length <= ABOUT_LIMIT, id);
    assert.equal(instructionsOf(bot), `The user calls you ${JSON.stringify(name)}.\n\n${instructions}`);
    assert.ok(bot.suggestions.length > 0, id);
    assert.equal(bot.routines, undefined);
    assert.equal(botTemplate(`skydocked-bot://install/${id}/${version + 1}`), undefined);
    assert.equal(botTemplate(address + "?instructions=other"), undefined);
  }
});

test("direct launches ask first, a return from the catalog installs once and preserves edits", async () => {
  openWindow("");
  document.querySelectorAll = () => [];
  document.getElementById = () => ({});
  let catalog;
  window.open = (url) => { catalog = new URL(url); };
  answers["plugin:deep-link|get_current"] = () => [link];
  const { start, core, currentBot } = await load("/src/ui/session.ts");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  const { openTemplates, watchTemplates } = await load("/src/native/templates.ts");
  const { parseBot } = await load("/src/core/saved.ts");
  const { profileOf } = await load("/src/native/home.ts");
  await start();
  const count = core.snapshot().bots.length;
  await watchTemplates();
  assert.equal(core.snapshot().bots.length, count);
  assert.equal(overlays.get().dialogs.at(-1).title, "Add Dr. Eggbot?");
  overlays.set({ dialogs: [] });

  const follow = async (address = link) => {
    openTemplates();
    assert.equal(catalog.origin + catalog.pathname, "https://www.skydocked.com/bots");
    await emit("deep-link://new-url", [address + "?" + catalog.hash.slice(1)]);
  };
  for (const { id, version, name, instructions } of templates) {
    if (id === eggbot.id) continue;
    const address = `skydocked-bot://install/${id}/${version}`;
    await follow(address);
    const added = currentBot();
    assert.equal(added.templateId, id);
    assert.equal(added.name, name);
    assert.equal(added.instructions, instructions);
    assert.equal(added.apps, undefined);
    assert.deepEqual(added.routines, []);
    assert.equal(overlays.get().dialogs.length, 0);
    core.updateBot({ botId: added.id, patch: { instructions: "Edited by me" } });
    await emit("deep-link://new-url", [address]);
    assert.equal(currentBot().id, added.id);
    assert.equal(currentBot().instructions, "Edited by me");
    assert.equal(core.snapshot().bots.length, count + 1);
    await core.deleteBot(added.id);
  }

  await follow();
  const bot = currentBot();
  assert.equal(bot.name, "Dr. Eggbot");
  assert.equal(parseBot(bot).templateId, "dr-eggbot");
  assert.equal(profileOf(bot).profile.templateId, "dr-eggbot");
  assert.ok(instructionsOf(bot).includes(botTemplate(link).instructions));
  assert.equal(bot.apps, undefined);
  assert.ok(bot.suggestions.some(({ label }) => label.includes("drafting")));
  assert.deepEqual(bot.routines, []);

  core.updateBot({ botId: bot.id, patch: { name: "My bot designer", instructions: "My changes" } });
  await follow();
  assert.equal(currentBot().id, bot.id);
  assert.equal(currentBot().instructions, "My changes");
  assert.equal(core.snapshot().bots.length, count + 1);
  await emit("deep-link://new-url", [link + "?from=" + crypto.randomUUID()]);
  assert.equal(overlays.get().dialogs.length, 0);
  assert.equal(currentBot().id, bot.id);
  assert.equal(core.snapshot().bots.length, count + 1);

  const used = link + "?" + catalog.hash.slice(1);
  core.updateBot({ botId: bot.id, patch: { hidden: true } });
  await follow();
  assert.match(overlays.get().toast.text, /Unarchive My bot designer/);
  assert.equal(core.snapshot().bots.length, count + 1);

  await core.deleteBot(bot.id);
  await emit("deep-link://new-url", [used]);
  assert.equal(overlays.get().dialogs.at(-1).title, "Add Dr. Eggbot?");
  assert.equal(core.snapshot().bots.length, count);
  overlays.set({ dialogs: [] });
  core.updateBot({ botId: core.snapshot().bots[0].id, patch: { name: "Dr. Eggbot" } });
  await follow();
  assert.match(overlays.get().toast.text, /already exists/);
  assert.equal(core.snapshot().bots.length, count);
});
