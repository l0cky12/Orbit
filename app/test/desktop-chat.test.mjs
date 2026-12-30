import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0", configurable: true });
await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}), querySelector: () => null });
answers.follow = ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 });
const calls = [];
const sends = [];
const selection = { provider: "ollama", model: "local-vision" };
const overview = { configured: selection, api: [{ provider: "ollama", key: null, models: [], problem: null }], cli: [] };
answers.box_placement = () => ({ defaultBox: null, assignments: [], privateBoxes: [] });
answers.chat_follow_ups = () => ({ sessionId: "original", messages: [], paused: false });
answers.send_message = ({ text }) => void sends.push(text);
answers.start_computer_use = args => { calls.push(args); return "Model report: Found"; };

const { core, start, view, currentBot } = await load("/src/ui/session.ts");
const { writeMessage, selectBot, sendAgain } = await load("/src/ui/actions.ts");
const { providers } = await load("/src/ui/models.ts");
const { pending } = await load("/src/core/attachments/pending.ts");
const { routeIntent, desktopTarget } = await load("/src/core/desktop-intent.ts");
const { openComputerUse } = await load("/src/ui/computer-use.ts");
const chat = await load("/src/ui/desktop-chat.ts");
await start();
const botId = core.createBot({ name: "Test", color: "purple", shape: "crest" });
selectBot(botId);
await settled();
view.set({ prefs: { ...view.get().prefs, picksModel: false, model: { ...selection, name: "Vision" } } });
providers.set({ overview });
const submit = text => {
  writeMessage(botId, text);
  return chat.offerDesktop(currentBot(), text);
};
const request = () => chat.desktopChat.get().request;
const task = "Open Helium, go to YouTube and find the latest video from Linus Tech Tips.";

test("public searches, examples and explanations do not invoke any desktop command", () => {
  for (const text of ["Find the latest Linus Tech Tips video.", "How do I open Helium?", "Don’t open Helium",
    "Explain what this command does", "“Open Helium”", "Open Helium\nThis is documentation", "Use the editing skill: Open Paint",
    "What is Computer Use?", "Please don't launch Firefox", "Search Gmail for tickets", "Do that again", "Open a pull request", "Open a GitHub issue for this."]) {
    assert.equal(submit(text), false, text);
  }
  assert.equal(request(), null);
  assert.deepEqual(calls, []);
});

test("recognizes apps, method constraints and paraphrases without matching a search topic", () => {
  for (const [text, target] of [[task, "Helium"], ["Use my desktop to open Helium and find this video. Do everything through the GUI.", "Helium"],
    ["Switch to the blank Notepad window. Type exactly Skydocked test 402 once.", "Notepad"],
    ["I want you to open up Helium and look up a tutorial", "Helium"], ["In Paint, draw a tree", "Paint"],
    ["Please launch Calculator", "Calculator"], ["Do that in Firefox instead", "Firefox"],
    ["Bring up Calculator.", "Calculator"], ["Can you do it in my browser instead?", undefined],
    ["Could you bring Edge to the front?", "Edge"], ["Find a guide using the GUI only", undefined]]) {
    assert.equal(routeIntent(text), "desktop", text);
    assert.equal(desktopTarget(text), target);
  }
});

test("decline and optional unavailable driver never start the controller or send a chat turn", async () => {
  assert.ok(submit("$cua-driver " + task));
  assert.equal(request()?.phase, "driver");
  chat.decision.cancel();
  assert.ok(submit(task));
  await settled();
  assert.equal(request()?.phase, "ready");
  const old = chat.decision;
  old.cancel();
  await old.approve();
  assert.equal(view.get().drafts[botId], task);
  assert.deepEqual(calls, []);
  assert.deepEqual(sends, []);
});

test("a delayed provider cannot revive a canceled request", async () => {
  const lookup = Promise.withResolvers();
  answers.provider_overview = () => lookup.promise;
  providers.set({ overview: null, configured: null });
  submit(task);
  assert.equal(request()?.phase, "checking");
  chat.decision.cancel();
  lookup.resolve(overview);
  await settled();
  assert.equal(request(), null);
  assert.deepEqual(calls, []);
  providers.set({ overview });
});

test("attachments, missing model, changes of model and switched chat fail closed", async () => {
  pending.set({ files: { [botId]: [{ path: "test" }] } });
  submit(task);
  assert.equal(request(), null);
  pending.set({ files: {} });
  providers.set({ overview: { ...overview, api: [] } });
  submit(task);
  await settled();
  assert.equal(request(), null);
  providers.set({ overview });
  submit(task);
  await settled();
  const old = chat.decision;
  const prefs = view.get().prefs;
  view.set({ prefs: { ...prefs, model: { ...prefs.model, model: "different" } } });
  await old.approve();
  view.set({ prefs });
  submit(task);
  await settled();
  const other = chat.decision;
  selectBot(core.snapshot().bots.find(bot => bot.id !== botId).id);
  await other.approve();
  selectBot(botId);
  await settled();
  assert.equal(request(), null);
  assert.deepEqual(calls, []);
});

test("rapid submit and double approval deliver once, bind the chat and keep the local report", async () => {
  submit(task);
  submit(task);
  await settled();
  const active = chat.decision;
  await Promise.all([active.approve(), active.approve()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chat.sessionId, "original");
  assert.equal(calls[0].chat.botId, botId);
  assert.equal(calls[0].chat.target, "Helium");
  assert.equal(calls[0].directDesktop, true);
  assert.equal(view.get().drafts[botId], "");
  assert.match(view.get().desktopReports[botId].at(-1).answer, /Model report: Found/);
  assert.deepEqual(sends, []);
});

test("replay goes only to chat and manual desktop and reviewed setup remain distinct", async () => {
  const before = calls.length;
  sendAgain(botId, task);
  await settled();
  assert.equal(calls.length, before);
  assert.deepEqual(sends, [task]);
  writeMessage(botId, task);
  await openComputerUse("desktop", botId);
  await openComputerUse("setup", botId);
  assert.deepEqual(calls.slice(before).map(c => c.directDesktop), [true, false]);
  assert.equal(view.get().drafts[botId], task);
});
