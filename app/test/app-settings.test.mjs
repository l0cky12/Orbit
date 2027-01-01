import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
const { core, refreshSettings, start, view } = await load("/src/ui/session.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");

test("applies a change of a Bot once, saves its id with it, and undoes it", async () => {
  const syncs = [];
  const files = [];
  let waiting = [];
  answers.multi_agent = ({ action }) => {
    if (action.kind === "listRooms") return { rooms: [] };
    if (action.kind !== "syncSettings") return {};
    syncs.push(action);
    return { changes: waiting };
  };
  answers.save_document = ({ key, text }) => { if (key === "skydocked") files.push(JSON.parse(text).value); };
  await start();
  const other = core.createBot({ name: "Mail", shape: "pebble", color: "blue" });
  await runMainWindow();
  await settled();
  assert.equal(syncs.at(-1).shown.primaryBot, null, "an agentd from before this field went still asks for it");
  assert.doesNotMatch(JSON.stringify(syncs), /telemetry|account|email/i);

  const ask = async (...changes) => {
    waiting = changes;
    const before = syncs.length;
    refreshSettings();
    await settled();
    return syncs.slice(before);
  };
  // agentd repeats a change until it hears that the file holds it.
  const heard = await (async () => {
    answers.multi_agent = ({ action }) => {
      if (action.kind !== "syncSettings") return { rooms: [] };
      syncs.push(action);
      if (action.done.length) waiting = [];
      return { changes: waiting };
    };
    return ask({ id: "a", setting: "bot_pinned", bot: other, value: true }, { id: "old", setting: "primary_bot", bot: other }, { id: "b", setting: "theme", value: "light" }, { id: "c", setting: "theme", value: "pink" }, { id: "d", setting: "permissions", value: "run" });
  })();
  const told = heard.find(({ done }) => done.length);
  assert.deepEqual(told.done.map(({ id, problem }) => [id, problem === null]), [["a", true], ["old", false], ["b", true], ["c", false], ["d", false]]);
  assert.ok(told.shown.pinnedBots.includes(other));
  const bots = () => core.snapshot().bots;
  const isPinned = () => bots().find(({ id }) => id === other).pinned === true;
  assert.equal(isPinned(), true);
  const withId = files.filter(({ view: saved }) => saved.appliedChanges?.includes("a"));
  assert.ok(withId.length > 0);
  for (const file of files) assert.equal(file.world.bots.find(({ id }) => id === other)?.pinned === true, file.view.appliedChanges?.includes("a") === true);

  overlays.get().toast.undo();
  assert.equal(view.get().theme, "dark");
  core.updateBot({ botId: other, patch: { pinned: false } });
  await ask({ id: "a", setting: "bot_pinned", bot: other, value: true });
  assert.equal(isPinned(), false, "a repeated change undid a newer choice of the user");
});

test("does not say that a change is done when the file could not be saved", async () => {
  const syncs = [];
  answers.multi_agent = ({ action }) => {
    if (action.kind !== "syncSettings") return { rooms: [] };
    syncs.push(action);
    return { changes: action.done.length ? [] : [{ id: "e", setting: "density", value: "compact" }] };
  };
  answers.save_document = () => { throw new Error("the disk is full"); };
  refreshSettings();
  await settled();
  assert.equal(syncs.some(({ done }) => done.length > 0), false);
  answers.save_document = () => {};
  refreshSettings();
  await settled();
  assert.deepEqual(syncs.find(({ done }) => done.length)?.done, [{ id: "e", problem: null }]);
  assert.equal(view.get().prefs.density, "compact");
});

test("shows where a Bot lives after the move is over, and brings it back", async () => {
  const { botComputers } = await load("/src/ui/session.ts");
  const { bringBack } = await load("/src/native/app-settings.ts");
  const place = { cloud: "fly", box: "dev" };
  const asked = [];
  answers.multi_agent = ({ action }) => {
    asked.push(action.kind);
    if (action.kind === "bringBack") return { computers: {} };
    return action.kind === "syncSettings" ? { changes: [], computers: { mail: place } } : { rooms: [] };
  };
  refreshSettings();
  await settled();
  assert.deepEqual(botComputers.get().places, { mail: place });
  await bringBack("mail");
  assert.ok(asked.includes("bringBack"));
  assert.deepEqual(botComputers.get().places, {});
  answers.multi_agent = ({ action }) => { if (action.kind === "bringBack") throw { kind: "conflict", message: "Mail is still working. Stop it first." }; return {}; };
  await bringBack("mail");
  assert.match(overlays.get().toast.text, /still working/);
});
