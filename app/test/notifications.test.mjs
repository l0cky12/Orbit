import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { beforeEach, test } from "node:test";
import { renderToString } from "react-dom/server";
import { load } from "./vite.mjs";

/* The server renderer refuses a store without a server snapshot. This has to run before the app imports React. */
const React = createRequire(import.meta.url)("react");
React.useSyncExternalStore = (_subscribe, get) => get();

const at = (hour) => new Date(Date.UTC(2026, 11, 1, hour)).toISOString();
const routine = { id: "news", botId: "pip", title: "Read the news", prompt: "Read", schedule: { kind: "interval", everySeconds: 86400 }, paused: false };
const run = (n, outcome) => ({ id: `turn-${n}`, routineId: "news", sessionId: `run-${n}`, startedAt: at(n), outcome });

const documents = {};
const { events, setFocus, notices, follows, list } = standInDesktop();
const { roster } = await load("/src/native/core.ts");
const { firstView } = await load("/src/ui/state.ts");
documents.skydocked = JSON.stringify({ version: 1, value: { world: roster(), view: firstView } });
const { runMainWindow } = await load("/src/native/desktop.ts");
const { core, currentBot, native, view } = await load("/src/ui/session.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { selectBot, toggleNotifications } = await load("/src/ui/actions.ts");
const { Sidebar } = await load("/src/components/sidebar/Sidebar.tsx");
await core.load();
await runMainWindow();
list(run(2, "completed"), run(1, "waiting_approval"));
const toldAtStart = notices.length;

function standInDesktop() {
  const callbacks = new Map();
  const events = new Map();
  const follows = new Map();
  const notices = [];
  let focused = true;
  let sendListing;
  const channel = ({ id }) => {
    let index = 0;
    return (message) => callbacks.get(id)({ index: index++, message });
  };
  const answers = {
    home_status: () => ({ kind: "local" }),
    load_documents: () => documents,
    desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null }),
    "plugin:event|listen": ({ event, handler }) => void events.set(event, (payload) => callbacks.get(handler)({ event, id: 1, payload })),
    follow({ botId, updates }) {
      follows.set(botId, channel(updates));
      follows.get(botId)({ kind: "opening", lastSeq: 0 });
    },
    follow_routines: ({ updates }) => void (sendListing = channel(updates)),
    notify: ({ notice }) => void notices.push(notice),
  };
  const page = new EventTarget();
  Object.assign(globalThis, {
    isTauri: true,
    __TAURI_INTERNALS__: {
      transformCallback: (callback) => callbacks.set(callbacks.size + 1, callback).size,
      unregisterCallback() {},
      invoke: async (command, args) => answers[command]?.(args) ?? null,
    },
    location: new URL("http://localhost/"),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    CSS: { escape: (text) => text },
    window: Object.assign(page, { setTimeout, isTauri: true }),
    requestAnimationFrame: setImmediate,
    Element: class {},
    HTMLElement: class {},
    document: { hasFocus: () => focused, getElementById: () => ({}), querySelectorAll: () => dialogsOnScreen() },
  });
  window.__TAURI_INTERNALS__ = globalThis.__TAURI_INTERNALS__;
  return {
    events, follows, notices,
    list: (...runs) => sendListing({ routines: [routine], runs }),
    setFocus(next) {
      focused = next;
      page.dispatchEvent(new Event(next ? "focus" : "blur"));
    },
  };
}

function dialogsOnScreen() {
  return overlays.get().dialogs.map(({ id, className, body }) => ({
    classList: { contains: (name) => className.split(" ").includes(name) },
    querySelector(selector) {
      const wanted = selector.split(" ").map((part) => part.slice(1, -1));
      return renderToString(body).split("<li").find((row) => wanted.every((attribute) => row.includes(attribute))) ?? null;
    },
    close: () => overlays.set({ dialogs: overlays.get().dialogs.filter((dialog) => dialog.id !== id) }),
  }));
}

let seq = 0;
const say = (botId, ...list) => follows.get(botId)({ kind: "events", events: list.map((event) => ({ seq: ++seq, at: at(9), ...event })) });
const reply = (botId, text) =>
  say(botId, { kind: "turn_started", turnId: `turn-${seq}`, text: "Hello" }, { kind: "assistant_message", content: [{ type: "text", text }] }, { kind: "turn_ended", status: "completed", reason: "" });
const told = () => notices.splice(0).map(({ threadId, title, body }) => [threadId, title, body]);
const openDialogs = () => overlays.get().dialogs.map(({ body }) => body.props);
const unreadCount = () => core.snapshot().bots.filter((bot) => bot.unread && !bot.hidden).length;

beforeEach(() => {
  overlays.set({ dialogs: [] });
  view.set({ prefs: { ...view.get().prefs, notify: true, sound: true } });
  setFocus(true);
  for (const { id } of core.snapshot().bots) core.updateBot({ botId: id, patch: { unread: false } });
  selectBot("pip");
  list();
  notices.length = 0;
});

test("a routine run that finishes, fails or waits for approval sends one notification each", () => {
  list(run(1, "running"));
  assert.deepEqual(told(), []);
  list(run(1, "waiting_approval"));
  list(run(1, "waiting_approval"));
  assert.deepEqual(told(), [["run-1", "Read the news needs your answer", "A routine of Pip"]]);
  list(run(1, "running"));
  list(run(1, "completed"));
  list(run(1, "completed"));
  assert.deepEqual(told(), [["run-1", "Read the news finished", "A routine of Pip"]]);
  list(run(2, "failed"), run(1, "completed"));
  assert.deepEqual(told(), [["run-2", "Read the news could not finish", "A routine of Pip"]]);
  list(run(3, "stopped"), run(2, "failed"), run(1, "completed"));
  assert.deepEqual(told(), []);
});

test("what was already so when Skydocked opened is not told, and following again misses nothing", () => {
  assert.equal(toldAtStart, 0);
  list(run(1, "running"));
  native.followRoutines();
  list(run(1, "completed"));
  assert.deepEqual(told(), [["run-1", "Read the news finished", "A routine of Pip"]]);
});

test("a reply sends a notification while the user is in another chat or another window", () => {
  reply("marlow", "Here is the report.");
  assert.deepEqual(told(), [["marlow", "Marlow", "Here is the report."]]);
  setFocus(false);
  reply("pip", "It is done.");
  assert.deepEqual(told(), [["pip", "Pip", "It is done."]]);
});

test("nothing is sent about the chat or the run on screen", () => {
  reply("pip", "It is done.");
  assert.deepEqual(told(), []);
  list(run(1, "running"));
  events.get("bot-opened")("run-1");
  list(run(1, "completed"));
  assert.deepEqual(told(), []);
  list(run(2, "completed"), run(1, "completed"));
  assert.deepEqual(told(), [["run-2", "Read the news finished", "A routine of Pip"]]);
  events.get("bot-opened")("run-2");
  setFocus(false);
  list(run(2, "failed"), run(1, "completed"));
  assert.deepEqual(told(), [["run-2", "Read the news could not finish", "A routine of Pip"]]);
});

test("the settings switch notifications and their sound off", () => {
  const prefer = (patch) => view.set({ prefs: { ...view.get().prefs, ...patch } });
  reply("marlow", "One");
  prefer({ sound: false });
  reply("marlow", "Two");
  assert.deepEqual(notices.splice(0).map(({ body, sound }) => [body, sound]), [["One", true], ["Two", false]]);
  prefer({ notify: false });
  reply("marlow", "Three");
  list(run(1, "completed"));
  assert.deepEqual(told(), []);
});

test("a muted Bot and its routines send nothing, but its reply still counts as unread", () => {
  toggleNotifications("marlow");
  toggleNotifications("pip");
  reply("marlow", "One");
  list(run(1, "completed"));
  assert.deepEqual(told(), []);
  assert.equal(unreadCount(), 1);
  toggleNotifications("marlow");
  toggleNotifications("pip");
  reply("marlow", "Two");
  assert.deepEqual(told(), [["marlow", "Marlow", "Two"]]);
});

test("a click opens the Bot, or the routine run", () => {
  const click = events.get("bot-opened");
  list(run(2, "completed"), run(1, "completed"));
  click("run-1");
  assert.deepEqual(openDialogs(), [{ botId: "pip", first: "news", runId: "run-1" }]);
  click("run-2");
  assert.deepEqual(openDialogs(), [{ botId: "pip", first: "news", runId: "run-2" }]);
  click("marlow");
  assert.deepEqual(openDialogs(), []);
  assert.equal(currentBot().id, "marlow");
  list();
  click("run-1");
  assert.deepEqual(openDialogs(), []);
  assert.equal(currentBot().id, "marlow");
  assert.equal(overlays.get().toast.text, "That conversation is no longer in Skydocked");
});

test("the count of unread conversations goes up, and back to zero as they are read", () => {
  assert.equal(unreadCount(), 0);
  reply("marlow", "One");
  reply("marlow", "Two");
  assert.equal(unreadCount(), 1);
  setFocus(false);
  reply("pip", "It is done.");
  assert.equal(unreadCount(), 2);
  const saidUnread = () => [...renderToString(React.createElement(Sidebar)).matchAll(/aria-label="(\w+), unread"/g)].map(([, name]) => name).toSorted();
  assert.deepEqual(saidUnread(), ["Marlow", "Pip"]);
  setFocus(true);
  assert.equal(unreadCount(), 1);
  selectBot("marlow");
  assert.equal(unreadCount(), 0);
  assert.deepEqual(saidUnread(), []);
});

const asking = () => [...renderToString(React.createElement(Sidebar)).matchAll(/aria-label="(\w+), asks you/g)].map(([, name]) => name);

test("the sidebar says which Bot asks for approval, until every request is decided", () => {
  const request = (callId) => [
    { kind: "tool_call", callId, tool: "write_file", input: { path: "notes.md" }, access: "needs_approval" },
    { kind: "waiting_approval", callId, reason: "Changes a file" },
  ];
  const decided = (callId, decision) => ({ kind: "approval_decided", callId, decision });
  say("marlow", { kind: "turn_started", turnId: "asking", text: "Write it down" });
  assert.deepEqual(asking(), []);
  say("marlow", ...request("one"), ...request("two"));
  assert.deepEqual(asking(), ["Marlow"]);
  say("marlow", decided("one", "approve"));
  assert.deepEqual(asking(), ["Marlow"]);
  say("marlow", decided("two", "deny"));
  assert.deepEqual(asking(), []);
  say("marlow", { kind: "turn_ended", status: "completed", reason: "" });
});

test("a question card keeps asking in the sidebar while the user writes about something else", () => {
  const ended = { kind: "turn_ended", status: "completed", reason: "" };
  const questions = [{ id: "when", prompt: "When?", options: [{ id: "now", label: "Now" }] }];
  say("marlow", { kind: "turn_started", turnId: "card", text: "Plan it" },
    { kind: "tool_call", callId: "when", tool: "ask_question", input: { questions }, access: "safe" }, { kind: "tool_result", callId: "when", status: "ok", output: "" }, ended);
  assert.deepEqual(asking(), ["Marlow"]);
  reply("marlow", "Something else.");
  assert.deepEqual(asking(), ["Marlow"]);
  say("marlow", { kind: "turn_started", turnId: "settled", text: "", card: { callId: "when", state: "dismissed" } }, ended);
  assert.deepEqual(asking(), []);
});

test("coming back to the window keeps a mark that the user made", () => {
  core.updateBot({ botId: "pip", patch: { unread: true } });
  setFocus(false);
  reply("pip", "It is done.");
  setFocus(true);
  assert.equal(unreadCount(), 1);
});
