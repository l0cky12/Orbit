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
const opened = [];
answers.open_user_browser = ({ page }) => { opened.push(page); if (opened.fail) throw { kind: "refused", message: opened.fail }; return page.name ?? "Helium"; };
answers.start_computer_use = args => { calls.push(args); return "Model report: Found"; };

const { core, start, view, currentBot } = await load("/src/ui/session.ts");
const { writeMessage, selectBot, sendAgain } = await load("/src/ui/actions.ts");
const { providers } = await load("/src/ui/models.ts");
const { pending } = await load("/src/core/attachments/pending.ts");
const { desktopRoute } = await load("/src/core/desktop-intent.ts");
const { openComputerUse } = await load("/src/ui/computer-use.ts");
const chat = await load("/src/ui/desktop-chat.ts");
const { onKeyDown, stopOnEscape } = await load("/src/ui/keyboard.ts");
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

test("a request that only opens a page uses the browser at once, without a question, a model or the screen", async () => {
  const x = "https://x.com/";
  for (const [text, page] of [
    // Sent on 30 December 2026. Each one got a refusal or a question.
    ["Can you go to open up my browser and can you go to X dot com.", { url: x }],
    ["Use Computer Use to open my browser and go to x.com", { url: x }],
    ["Use Computer Use to open my browser and go to x.com helium", { name: "Helium", url: x }],
    ["Use Computer Use to open Helium and go to x.com", { name: "Helium", url: x }],
    ["open up x.com on my browser", { url: x }], ["hey could you open x.com for me please", { url: x }],
    ["Go to Wikipedia in Firefox.", { name: "Firefox", url: "https://www.wikipedia.org/" }],
    ["can you load up my default browser and go to reddit", { url: "https://www.reddit.com/" }],
    ["open youtube", { url: "https://www.youtube.com/" }], ["Open my browser", { url: "about:blank" }], ["open a new tab", { url: "about:blank" }],
  ]) {
    const before = opened.length;
    assert.equal(submit(text), true, text);
    await settled();
    assert.deepEqual(opened.slice(before), [page], text);
    assert.equal(view.get().drafts[botId], "", text);
  }
  assert.equal(request(), null);
  assert.deepEqual(calls, []);
  assert.deepEqual(sends, []);
  assert.match(view.get().desktopReports[botId].at(-3).answer, /^Opened https:\/\/www\.youtube\.com\/ in a new Helium tab\.$/);
});

test("a second Enter opens nothing more, and a page that cannot open leaves the message in place", async () => {
  const text = "open x.com";
  const before = opened.length;
  submit(text);
  assert.equal(chat.offerDesktop(currentBot(), view.get().drafts[botId]), false);
  await settled();
  assert.equal(opened.length, before + 1);
  opened.fail = "Firefox is not installed on this PC.";
  submit("open x.com in firefox");
  await settled();
  opened.fail = undefined;
  assert.equal(view.get().drafts[botId], "open x.com in firefox");
  assert.match(view.get().desktopReports[botId].at(-1).answer, /not installed/);
});

test("work inside a page names the page and browser, and never asks which app to use", () => {
  const blank = "about:blank";
  for (const [text, wanted] of [
    [task, { browser: { name: "Helium", url: "https://www.youtube.com/" } }],
    ["open x.com and click Following", { browser: { url: "https://x.com/" } }],
    ["open my browser and search for the weather", { browser: { url: blank } }],
    ["Use my desktop to open Helium and find this video. Do everything through the GUI.", { browser: { name: "Helium" } }],
    ["Please switch to Firefox and check my active tab.", { browser: { name: "Firefox" } }],
    ["I want you to open up Helium and look up a tutorial", { browser: { name: "Helium", url: blank } }],
    ["Can you do it in my browser instead?", { browser: {} }],
    ["Switch to the blank Notepad window. Type exactly Skydocked test 402 once.", { program: "Notepad" }],
    ["In Paint, draw a tree", { program: "Paint" }], ["Please launch Calculator", { program: "Calculator" }],
    ["Bring up Calculator.", { program: "Calculator" }], ["Open Notepad and type hello", { program: "Notepad" }],
    ["open x.com and go to openbots profile", { browser: { url: "https://x.com/" } }],
    ["Open Spotify", {}], ["open microsoft teams and message the office", {}], ["Launch the Lab Timer app", {}], ["Press enter", {}],
    ["Click the blue button on my screen", {}], ["Use Computer Use to rename the file on my desktop", {}], ["Find a guide using the GUI only", {}],
  ]) {
    assert.deepEqual(desktopRoute(text), { kind: "desktop", ...wanted }, text);
  }
});

test("a file, a reading request or a mention of a site opens nothing", () => {
  for (const text of ["open notes.md", "Open the settings.json file", "go to example.com and summarize it", "Is x.com down?",
    "Write a post for x.com", "the email says open x.com", "don't open x.com", "\u201copen x.com\u201d", "write code to open my browser and go to x.com", "Go to the store and buy milk", "Open my calendar"]) {
    assert.deepEqual(desktopRoute(text), { kind: "chat" }, text);
  }
});

test("a message that only resembles a request never takes over the desktop", () => {
  for (const text of ["Focus on the budget first", "Launch a marketing campaign for our spring fair", "Launch our new app", "Press release for the robotics club",
    "Click-through rates explained", "Click rates are down, why", "Activate my creative side", "Bring John up to speed", "Switch to Spanish", "Open House flyer ideas",
    "Open Source licenses compared", "Start Small, a book summary", "Focus on word choice", "Use my computer specs to recommend a GPU", "Use the mouse as a metaphor in the poem",
    "Look up reviews on the desktop computer I bought", "Write an essay on Chrome extensions", "Use Edge cases in the tests", "In Paint terms, what is a layer",
    "Use Chrome or Firefox for school laptops?", "Open Netflix and Chill meme ideas"]) {
    assert.deepEqual(desktopRoute(text), { kind: "chat" }, text);
  }
});

test("an unavailable driver starts nothing until the user picks the native one", async () => {
  assert.ok(submit("$cua-driver " + task));
  assert.equal(request()?.phase, "driver");
  await settled();
  const old = chat.decision;
  old.cancel();
  await old.run();
  assert.equal(request(), null);
  assert.equal(view.get().drafts[botId], "$cua-driver " + task);
  assert.deepEqual(calls, []);
  assert.deepEqual(sends, []);
});

test("Escape cancels the chosen mode, and closes a menu before the notice about a missing driver", async () => {
  const press = handler => handler({ key: "Escape", target: null, preventDefault() {}, stopPropagation() {} });
  chat.desktopChat.set({ armed: botId });
  press(onKeyDown);
  assert.equal(chat.desktopChat.get().armed, null);

  submit("$cua-driver " + task);
  press(stopOnEscape);
  assert.equal(request()?.phase, "driver", "a menu still gets the key");
  press(onKeyDown);
  assert.equal(request(), null);
  await settled();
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

test("Escape cancels a request that is starting and stops one that runs", async () => {
  const stopped = [];
  answers.stop_computer_use = () => void stopped.push(true);
  const press = (key, isComposing = false) => {
    const event = { key, isComposing, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    stopOnEscape(event);
    return event.defaultPrevented;
  };
  assert.equal(press("Escape"), false, "Escape keeps its other uses while nothing runs");

  const lookup = Promise.withResolvers();
  const placement = answers.box_placement;
  answers.box_placement = () => lookup.promise;
  submit(task);
  assert.equal(request()?.phase, "checking");
  assert.equal(press("a"), false);
  assert.equal(press("Escape", true), false, "Escape closes an input method first");
  assert.equal(press("Escape"), true);
  assert.equal(request(), null);
  lookup.resolve(placement());
  answers.box_placement = placement;
  await settled();
  assert.deepEqual(calls, [], "a canceled request never starts");
  assert.deepEqual(stopped, []);

  const original = answers.start_computer_use;
  const session = Promise.withResolvers();
  let steps;
  answers.start_computer_use = ({ chat }) => { steps = channel(chat.steps); return session.promise; };
  submit(task);
  await settled();
  assert.equal(request()?.phase, "running");
  assert.equal(request().step, undefined);
  steps("Typing in Inbox - Firefox");
  assert.equal(request().step, "Typing in Inbox - Firefox", "the chat says what the bot does now");
  assert.equal(press("Escape"), true);
  await settled();
  assert.deepEqual(stopped, [true]);
  assert.equal(view.get().drafts[botId], task);
  assert.ok(submit("stop"), "the word stops it too");
  assert.deepEqual(stopped, [true, true]);
  session.resolve("Computer Use stopped.");
  await settled();
  assert.equal(request(), null);
  steps("Clicking in Inbox - Firefox");
  assert.equal(request(), null, "a late step does not bring the session back");
  answers.start_computer_use = original;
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
  const placement = answers.box_placement;
  const prefs = view.get().prefs;
  for (const change of [
    () => view.set({ prefs: { ...prefs, model: { ...prefs.model, model: "different" } } }),
    () => writeMessage(botId, "something else"),
    () => selectBot(core.snapshot().bots.find(bot => bot.id !== botId).id),
  ]) {
    const lookup = Promise.withResolvers();
    answers.box_placement = () => lookup.promise;
    submit(task);
    await settled();
    assert.equal(request()?.phase, "checking");
    change();
    lookup.resolve(placement());
    await settled();
    view.set({ prefs });
    selectBot(botId);
  }
  answers.box_placement = placement;
  await settled();
  assert.equal(request(), null);
  assert.deepEqual(calls, []);
});

test("one Enter starts the task without a confirmation, a second one does nothing, and both bind the chat and keep the local report", async () => {
  submit(task);
  submit(task);
  await settled();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chat.sessionId, "original");
  assert.equal(calls[0].chat.botId, botId);
  assert.deepEqual(calls[0].chat.browser, { name: "Helium", url: "https://www.youtube.com/" });
  assert.equal(calls[0].directDesktop, true);
  assert.equal(calls[0].color, "#8a42ff");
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

test("Linux menu arms an empty composer without sharing, cancels, and starts a free-form task once", async () => {
  Object.defineProperty(navigator, "userAgent", { value: "X11; Linux x86_64", configurable: true });
  const before = calls.length;
  writeMessage(botId, "");
  chat.selectDesktop(botId);
  assert.equal(chat.desktopChat.get().armed, botId);
  assert.equal(submit("   "), true);
  writeMessage(botId, "Keep my draft");
  chat.cancelDesktopMode(botId);
  assert.equal(view.get().drafts[botId], "Keep my draft");
  assert.equal(submit("Explain what a desktop is"), false);
  assert.equal(calls.length, before);
  writeMessage(botId, "");
  chat.selectDesktop(botId);
  assert.equal(submit("Type a greeting in the editor"), true);
  assert.equal(chat.desktopChat.get().armed, null);
  await settled();
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).draft, "Type a greeting in the editor");
  assert.equal(calls.at(-1).chat.sessionId, "original");
  assert.equal(request(), null);
});

test("Linux starts directly, binds the task once and distinguishes launch from focus", async () => {
  const before = calls.length;
  assert.equal(submit("Open Calculator"), true);
  submit("Open Calculator");
  await settled();
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).directDesktop, true);
  assert.equal(calls.at(-1).chat.target, "Calculator");
  assert.equal(view.get().drafts[botId], "");
  submit("Switch to Calculator");
  await settled();
  assert.equal(calls.at(-1).chat.target, undefined);
  submit("Open Helium");
  await settled();
  assert.deepEqual(opened.at(-1), { name: "Helium", url: "about:blank" });
  assert.equal(calls.length, before + 2);
  submit("Open Google in Helium and search for plants");
  await settled();
  assert.equal(calls.at(-1).chat.browser.name, "Helium");
});

test("follow-ups bind to the original session and never replay assistant output", async () => {
  submit("Switch to my text editor and type hello");
  await settled();
  const before = calls.length;
  submit("Now scroll down");
  await settled();
  assert.equal(calls.length, before + 1);
  assert.match(calls.at(-1).draft, /Current request: Now scroll down/);
  assert.doesNotMatch(calls.at(-1).draft, /Model report/);
  const read = answers.chat_follow_ups;
  try {
    answers.chat_follow_ups = () => ({ sessionId: "different", messages: [], paused: false });
    submit("Use Computer Use to do that.");
    await settled();
    assert.equal(calls.length, before + 1);
    assert.equal(view.get().drafts[botId], "Use Computer Use to do that.");
  } finally { answers.chat_follow_ups = read; }
  assert.equal(submit("Use Computer Use to do that."), true);
  await settled();
  assert.equal(calls.length, before + 1);
});

test("Linux menu starts an existing draft directly and preserves it on failure", async () => {
  const before = calls.length;
  const original = answers.start_computer_use;
  answers.start_computer_use = args => { calls.push(args); throw new Error("No display"); };
  try {
    writeMessage(botId, "Type a greeting");
    chat.selectDesktop(botId);
    await settled();
    assert.equal(request(), null);
    assert.equal(calls.length, before + 1);
    assert.equal(view.get().drafts[botId], "Type a greeting");
    assert.equal(chat.desktopChat.get().armed, null);
  } finally { answers.start_computer_use = original; }
});

test("a Windows follow-up preserves browser scope, never relaunches, and repeats the last action", async () => {
  Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0", configurable: true });
  submit("Open Google in Helium and search for trees");
  await settled();
  const initial = calls.at(-1).chat;
  assert.ok(initial.browser.url);
  submit("Scroll down");
  await settled();
  const next = calls.at(-1);
  assert.equal(next.chat.resume, initial.requestId);
  assert.deepEqual(next.chat.browser, { name: "Helium" });
  submit("Do that again");
  await settled();
  assert.equal(calls.at(-1).draft, next.draft);
  assert.equal(calls.at(-1).chat.resume, next.chat.requestId);
  assert.deepEqual(calls.at(-1).chat.browser, { name: "Helium" });
  chat.leaveDesktopChat(botId);
  assert.equal(submit("Scroll down"), false);
});

test("a link or an expired task cannot give a follow-up desktop access", async () => {
  submit("Open Google in Helium");
  await settled();
  const before = calls.length;
  assert.equal(submit("Scroll down"), false);
  assert.equal(submit("Click the second one"), false);
  assert.equal(calls.length, before);
  submit("Open Google in Helium and search for trees");
  await settled();
  assert.equal(calls.length, before + 1);
  const now = Date.now;
  try {
    Date.now = () => now() + 121_000;
    assert.equal(submit("Click the second one"), false);
    await settled();
    assert.equal(calls.length, before + 1);
  } finally { Date.now = now; }
});
