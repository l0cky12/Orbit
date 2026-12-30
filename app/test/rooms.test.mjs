import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, emit, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

const actions = [];
const decided = [];
const stopped = [];
answers.stop_run = (turn) => void stopped.push(turn);
let trouble = null;
answers.multi_agent = ({ action }) => {
  actions.push(action);
  if (trouble && action.kind === "syncAgents") throw trouble;
  return answers.answer?.(action) ?? {};
};
answers.decide_run = (decision) => void decided.push(decision);
answers.follow = () => {};
answers.forget_bot = () => {};
answers.reset_conversations = () => {};
let connected = false;
answers.desktop_status = () => ({ agentd: connected ? { state: "connected", url: "http://127.0.0.1" } : { state: "connecting" } });
await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { instructionsOf } = await load("/src/native/core.ts");
const { core, start, view } = await load("/src/ui/session.ts");
const { selectBot, startOver } = await load("/src/ui/actions.ts");
const { runMainWindow } = await load("/src/native/desktop.ts");
const { registeredBots } = await load("/src/native/roster.ts");
const { client, httpClient, isMissing } = await load("/src/components/multi-agent/client.ts");
const { whoRepliesEntry } = await load("/src/components/multi-agent/RoomDialogs.tsx");
const state = await load("/src/components/multi-agent/state.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");

const at = (minute) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const started = (seq, text, from) => ({ seq, at: at(0), kind: "turn_started", turnId: `turn-${seq}`, text, ...(from && { from }) });
await start();
await runMainWindow();
await settled();

const syncs = () => actions.filter(({ kind }) => kind === "syncAgents");
const lastSync = () => syncs().at(-1);

test("a message of a teammate shows as a message from that Bot", () => {
  const chat = addEvents(emptyChat, [started(2, "Pip, the notes are ready", { kind: "teammate", id: "marlow", name: "Marlow" })]);
  const message = chat.items.find(({ kind }) => kind === "text");
  assert.deepEqual([message.from, message.author, message.md], ["bot", "marlow", "Pip, the notes are ready"]);
  assert.equal(chat.items.some(({ from }) => from === "user"), false);
});

test("a worker that ended shows as an event, and never as the words of the user", () => {
  for (const [status, lead] of [["completed", "Worker finished:"], ["failed", "Worker failed:"], ["stopped", "Worker stopped:"]]) {
    const chat = addEvents(emptyChat, [started(2, 'The background worker "Research" ended.', { kind: "subagent", id: "w1", title: "Research", status })]);
    const event = chat.items.find(({ kind }) => kind === "event");
    assert.deepEqual([event.lead, event.detail], [lead, "Research"]);
    assert.equal(chat.items.some(({ kind }) => kind === "text"), false);
  }
});

test("a turn of the user is still the user's", () => {
  const chat = addEvents(emptyChat, [started(2, "Hello")]);
  assert.equal(chat.items.find(({ kind }) => kind === "text").from, "user");
});

test("each tool of the Bots has a readable title", () => {
  const titles = [
    ["create_bot", { name: "Pip" }, "Create bot Pip"],
    ["list_teammates", {}, "List teammates"],
    ["send_to_agent", { to: "Pip", message: "hi" }, "Message Pip"],
    ["read_transcript", { agent: "Pip" }, "Read the chat of Pip"],
    ["spawn_subagent", { title: "Research", task: "x" }, "Start a worker: Research"],
    ["check_subagent", { id: "w1" }, "Check a worker"],
    ["message_subagent", { id: "w1", message: "x" }, "Message a worker"],
    ["stop_subagent", { id: "w1" }, "Stop a worker"],
  ];
  for (const [tool, input, title] of titles) {
    const chat = addEvents(emptyChat, [
      started(2, "Go"),
      { seq: 3, at: at(0), kind: "tool_call", callId: `call-${tool}`, tool, input, access: "safe" },
    ]);
    assert.equal(chat.items.find(({ kind }) => kind === "tool").title, title, tool);
  }
});

test("Who replies shows the selected room mode and only offers Auto on supported daemons", () => {
  const members = [{ id: "pip", name: "Pip" }, { id: "marlow", name: "Marlow" }];
  const choices = (replyMode, speakerId = null) => whoRepliesEntry({ id: "r1", members, replyMode, speakerId })[0].sub;
  const auto = choices("auto");
  assert.deepEqual(auto.map(({ label }) => label), ["Auto", "Everyone", "Speaker"]);
  assert.equal(auto[0].checked, true);
  assert.equal(auto[1].checked, false);
  assert.equal(choices("everyone")[1].checked, true);
  const speaker = choices("speaker", "marlow")[2];
  assert.equal(speaker.value, "Marlow");
  assert.deepEqual(speaker.sub.map(({ label, checked }) => [label, checked]), [["Pip", false], ["Marlow", true]]);
  assert.deepEqual(choices(undefined).map(({ label }) => label), ["Everyone", "Speaker"]);
  assert.deepEqual(whoRepliesEntry({ members }), []);
});

test("the desktop client names one action for each call, and the page names no route", async () => {
  assert.ok(client);
  actions.length = 0;
  answers.answer = ({ kind }) => ({ listRooms: { rooms: [] }, readRoom: { room: { id: "r1" } }, createRoom: { room: { id: "r1" } }, updateRoom: { room: { id: "r1" } }, setSpeaker: { room: { id: "r1" } }, listSubagents: { subagents: [] } })[kind] ?? {};
  await client.rooms();
  await client.room("r1");
  await client.createRoom("Plan", ["a", "b"]);
  await client.updateRoom("r1", { title: "New" });
  await client.updateRoom("r1", { replyMode: "auto" });
  await client.setSpeaker("r1", "pip");
  await client.setSpeaker("r1", null);
  await client.deleteRoom("r1");
  await client.post("r1", "Hi", "m1");
  await client.stopRoom("r1");
  await client.stopTurn("s1", "t1");
  assert.deepEqual(stopped, [{ sessionId: "s1", turnId: "t1" }]);
  await client.subagents("pip");
  await client.stopSubagent("w1");
  await client.decide("s1", "c1", true);
  assert.deepEqual(actions, [
    { kind: "listRooms" },
    { kind: "readRoom", room: "r1" },
    { kind: "createRoom", title: "Plan", members: ["a", "b"] },
    { kind: "updateRoom", room: "r1", title: "New" },
    { kind: "updateRoom", room: "r1", replyMode: "auto" },
    { kind: "setSpeaker", room: "r1", speaker: "pip" },
    { kind: "setSpeaker", room: "r1", speaker: null },
    { kind: "deleteRoom", room: "r1" },
    { kind: "postToRoom", room: "r1", text: "Hi", id: "m1" },
    { kind: "stopRoom", room: "r1" },
    { kind: "listSubagents", agent: "pip" },
    { kind: "stopSubagent", id: "w1" },
  ]);
  assert.deepEqual(decided, [{ sessionId: "s1", callId: "c1", allow: true }]);
});

test("the page version sends each call to one route of agentd and escapes the ids", async () => {
  const sent = [];
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const http = httpClient(async (path, init) => {
    sent.push([init.method, path, init.body && JSON.parse(init.body)]);
    return path === "/v1/rooms" && init.method === "GET" ? answer({ rooms: [{ id: "r1" }] }) : path.endsWith("/gone") ? answer({ error: "no such room" }, 404) : answer({ room: {}, subagents: [] });
  });
  assert.deepEqual(await http.rooms(), [{ id: "r1" }]);
  await http.room("a/b");
  await http.createRoom("Plan", ["a", "b"]);
  await http.updateRoom("r1", { members: ["a"] });
  await http.updateRoom("r1", { replyMode: "auto" });
  await http.setSpeaker("r1", null);
  await http.deleteRoom("r1");
  await http.post("r1", "Hi", "m1");
  await http.stopRoom("r1");
  await http.stopTurn("s/1", "t1");
  await http.subagents("pip");
  await http.stopSubagent("w1");
  await http.decide("s1", "c1", false);
  assert.deepEqual(sent.slice(1), [
    ["GET", "/v1/rooms/a%2Fb", undefined],
    ["POST", "/v1/rooms", { title: "Plan", members: ["a", "b"] }],
    ["PATCH", "/v1/rooms/r1", { members: ["a"] }],
    ["PATCH", "/v1/rooms/r1", { replyMode: "auto" }],
    ["PATCH", "/v1/rooms/r1", { speaker: null }],
    ["DELETE", "/v1/rooms/r1", undefined],
    ["POST", "/v1/rooms/r1/messages", { text: "Hi", id: "m1" }],
    ["POST", "/v1/rooms/r1/stop", {}],
    ["POST", "/v1/sessions/s%2F1/stop", { turnId: "t1" }],
    ["GET", "/v1/subagents?agent=pip", undefined],
    ["POST", "/v1/subagents/w1/stop", {}],
    ["POST", "/v1/sessions/s1/approvals/c1", { decision: "deny" }],
  ]);
  const error = await http.room("gone").catch((trouble) => trouble);
  assert.equal(error.message, "no such room");
  assert.equal(isMissing(error), true);
});

const worker = (status, finishedAt) => ({ id: status, title: status, status, sessionId: "s", result: "", createdAt: at(0), finishedAt, activity: "", approvals: [] });

test("a pill shows for a worker that runs and for one that ended in the last five minutes", () => {
  const now = Date.parse(at(10));
  const shown = state.shownWorkers([worker("running", null), worker("completed", at(6)), worker("failed", at(4)), worker("stopped", at(9))], now);
  assert.deepEqual(shown.map(({ id }) => id), ["running", "completed", "stopped"]);
  const asking = { ...worker("completed", at(1)), cards: [{ kind: "draft", sessionId: "s", callId: "c", draftId: "d" }] };
  assert.deepEqual(state.shownWorkers([asking, { ...asking, cards: [] }], now), [asking]);
});

test("a room says who works", () => {
  const member = (name, status) => ({ id: name, name, sessionId: name, status });
  assert.equal(state.workingLine([member("Quill", "idle"), member("Pip", "idle")]), "");
  assert.equal(state.workingLine([member("Quill", "running"), member("Pip", "idle")]), "Quill is working");
  assert.equal(state.workingLine([member("Quill", "running"), member("Pip", "running"), member("Tally", "waiting_approval")]), "Quill, Pip and Tally are working");
  assert.equal(state.workingLine([member("Quill", "waiting_approval")]), "Quill waits for your approval");
});

test("a message of a room becomes an item of the transcript", () => {
  const message = (kind, authorId) => ({ seq: 1, id: "m", kind, authorId, authorName: "Quill", text: "Hi", at: at(0) });
  assert.deepEqual(state.itemOf(message("user", null)), { id: "m", kind: "text", from: "user", md: "Hi" });
  assert.deepEqual(state.itemOf(message("agent", "quill")), { id: "m", kind: "text", from: "bot", md: "Hi", author: "quill" });
  assert.deepEqual(state.itemOf(message("note", "quill")), { id: "m", kind: "note", label: "Hi" });
});

test("typing @ offers the members, and a pick writes the name", () => {
  const members = [{ name: "Chief of Staff" }, { name: "Pip" }, { name: "Marlow" }];
  assert.deepEqual(state.mentionAt("hello @pi", 9), { start: 6, query: "pi" });
  assert.equal(state.mentionAt("mail me@pi", 10), null);
  assert.equal(state.mentionAt("hello @pip and", 14), null);
  assert.deepEqual(state.findMembers(members, "").map(({ name }) => name), ["Chief of Staff", "Pip", "Marlow"]);
  assert.deepEqual(state.findMembers(members, "st").map(({ name }) => name), ["Chief of Staff"]);
  assert.deepEqual(state.findMembers(members, "ma").map(({ name }) => name), ["Marlow"]);
  assert.deepEqual(state.withMention("hello @pi there", { start: 6, query: "pi" }, "Pip"), { text: "hello @Pip there", caret: 11 });
  assert.deepEqual(state.withMention("@", { start: 0, query: "" }, "Chief of Staff"), { text: "@Chief of Staff ", caret: 16 });
});

test("a room opens, closes when a Bot is chosen, and is gone when agentd forgets it", async () => {
  const [first] = core.snapshot().bots;
  state.openRoom("r1");
  assert.equal(state.team.get().open, "r1");
  selectBot(first.id);
  assert.equal(state.team.get().open, null);
  assert.equal(state.team.get().room, null);

  answers.answer = ({ kind }) => {
    if (kind === "readRoom") throw { kind: "missing", message: "there is no such room" };
    return {};
  };
  state.openRoom("r2");
  await state.refreshRoom();
  assert.equal(state.team.get().open, null);
});

test("room drafts survive navigation and only the submitted draft enters the outbox", async () => {
  const post = Promise.withResolvers();
  answers.answer = ({ kind }) => kind === "postToRoom" ? post.promise : { rooms: [] };
  state.openRoom("r1");
  state.writeRoomDraft("r1", "  First ");
  state.openRoom("r2");
  state.writeRoomDraft("r2", "Second");
  selectBot(core.snapshot().bots[0].id);
  state.openRoom("r1");
  const draft = () => state.team.get().drafts.get(state.team.get().open);
  assert.equal(draft(), "  First ");
  const sending = state.postMessage("r1", draft().trim());
  assert.equal(draft(), undefined);
  const [outgoing] = state.team.get().outgoing;
  assert.equal(outgoing.text, "First");
  state.writeRoomDraft("r1", "First");
  post.reject(new Error("Offline"));
  await sending;
  assert.equal(state.team.get().outgoing[0].error, "Offline");
  state.openRoom("r2");
  assert.equal(draft(), "Second");
  answers.answer = () => ({ rooms: [] });
  await state.postMessage("r1", outgoing.text, outgoing.id);
  assert.equal(state.team.get().drafts.get("r1"), "First");
  state.writeRoomDraft("r1", "");
  assert.equal(state.team.get().drafts.has("r1"), false);
  answers.answer = () => { throw new Error("Offline"); };
  await assert.rejects(state.removeRoom("r2"), /Offline/);
  assert.equal(draft(), "Second");
  answers.answer = () => ({ rooms: [] });
  await state.removeRoom("r2");
  assert.equal(state.team.get().drafts.has("r2"), false);
});

test("an agentd without rooms hides the section, and any other trouble keeps what was shown", async () => {
  answers.answer = ({ kind }) => (kind === "listRooms" ? { rooms: [{ id: "r1", title: "Plan", members: [], lastMessage: null }] } : {});
  await state.refreshRooms();
  assert.equal(state.team.get().rooms.length, 1);
  answers.answer = () => {
    throw { kind: "unreachable", message: "agentd did not answer" };
  };
  await state.refreshRooms();
  assert.deepEqual([state.team.get().supported, state.team.get().rooms.length], [true, 1]);
  answers.answer = () => {
    throw { kind: "missing", message: "agentd answered 404 Not Found" };
  };
  await state.refreshRooms();
  assert.deepEqual([state.team.get().supported, state.team.get().rooms.length], [false, 0]);
  state.team.set({ supported: true });
});

test("a room is made, renamed and deleted through its own actions", async () => {
  actions.length = 0;
  answers.answer = ({ kind }) => (kind === "createRoom" ? { room: { id: "r9" } } : kind === "listRooms" ? { rooms: [] } : { room: { id: "r9" } });
  await state.makeRoom("Plan", ["a", "b"]);
  assert.equal(state.team.get().open, "r9");
  await state.changeRoom("r9", { title: "Plan B" });
  await state.removeRoom("r9");
  assert.equal(state.team.get().open, null);
  assert.deepEqual(actions.map(({ kind }) => kind).filter((kind) => kind !== "listRooms"), ["createRoom", "updateRoom", "deleteRoom"]);
});

test("agentd gets no roster while it is not connected, and then the whole one", async () => {
  assert.equal(syncs().length, 0);
  const saved = Promise.withResolvers();
  answers.answer = ({ kind }) => kind === "syncAgents" ? saved.promise : {};
  connected = true;
  await emit("desktop-changed");
  assert.equal(syncs().length, 1);
  assert.equal(registeredBots.get().ids.size, 0);
  saved.resolve({});
  await settled();
  const bots = core.snapshot().bots;
  assert.deepEqual([...registeredBots.get().ids], bots.map(({ id }) => id));
  assert.deepEqual(lastSync().bots.map(({ id }) => id), bots.map(({ id }) => id));
  for (const sent of lastSync().bots) {
    const bot = bots.find(({ id }) => id === sent.id);
    assert.deepEqual([sent.name, sent.about, sent.instructions], [bot.name, bot.about, instructionsOf(bot)]);
    assert.match(sent.instructions, new RegExp(`The user calls you "${bot.name}"`));
  }
});

test("a change of a name or of the instructions is sent, and one that does not show is not", async () => {
  const [first, second] = core.snapshot().bots;
  const before = syncs().length;
  core.updateBot({ botId: first.id, patch: { unread: true, pinned: true } });
  await settled();
  assert.equal(syncs().length, before);
  core.updateBot({ botId: first.id, patch: { name: "Pipster" } });
  await settled();
  assert.equal(syncs().length, before + 1);
  assert.equal(lastSync().bots.find(({ id }) => id === first.id).name, "Pipster");
  core.updateBot({ botId: second.id, patch: { about: "Checks forecasts." } });
  await settled();
  assert.equal(lastSync().bots.find(({ id }) => id === second.id).about, "Checks forecasts.");
  core.updateBot({ botId: second.id, patch: { instructions: "Always answer in rhyme." } });
  await settled();
  assert.match(lastSync().bots.find(({ id }) => id === second.id).instructions, /Always answer in rhyme\./);
});

test("the model of a message comes first, then the model of the Bot", async () => {
  const [, second] = core.snapshot().bots;
  const own = { provider: "claude-cli", model: "claude-opus-5-6", effort: "high" };
  const chosen = { provider: "codex-cli", model: "gpt-6.3-astra", name: "Astra", effort: "low" };
  const selectionOf = (botId) => lastSync().bots.find(({ id }) => id === botId).selection;
  core.updateBot({ botId: second.id, patch: { selection: own } });
  view.set({ prefs: { ...view.get().prefs, picksModel: false, model: chosen } });
  await settled();
  assert.deepEqual(selectionOf(second.id), { provider: "codex-cli", model: "gpt-6.3-astra", effort: "low" });
  view.set({ prefs: { ...view.get().prefs, picksModel: true } });
  await settled();
  assert.deepEqual(selectionOf(second.id), own);
});

test("a roster that agentd refused is sent again when the connection changes", async () => {
  const [first] = core.snapshot().bots;
  trouble = { kind: "unreachable", message: "agentd did not answer" };
  const before = syncs().length;
  core.updateBot({ botId: first.id, patch: { name: "Pippin" } });
  await settled();
  assert.equal(syncs().length, before + 1);
  assert.equal(overlays.get().toast.text, "agentd did not answer");
  core.updateBot({ botId: first.id, patch: { pinned: false } });
  await settled();
  assert.equal(syncs().length, before + 1);
  trouble = null;
  await emit("desktop-changed");
  await settled();
  assert.equal(syncs().length, before + 2);
  assert.equal(lastSync().bots.find(({ id }) => id === first.id).name, "Pippin");
  await emit("desktop-changed");
  await settled();
  assert.equal(syncs().length, before + 2);
});

test("a Bot that is deleted leaves the roster", async () => {
  const bots = core.snapshot().bots;
  const gone = bots.at(-1);
  core.deleteBot(gone.id);
  await settled();
  assert.equal(lastSync().bots.some(({ id }) => id === gone.id), false);
  assert.equal(lastSync().bots.length, bots.length - 1);
});

test("Start over sends the roster again, also when the Bots look the same", async () => {
  startOver();
  await settled();
  assert.deepEqual(lastSync().bots.map(({ id }) => id), ["chief-of-staff"]);
  const before = syncs().length;
  startOver();
  await settled();
  assert.equal(syncs().length, before + 1);
  assert.deepEqual(lastSync().bots.map(({ id }) => id), ["chief-of-staff"]);
});

test("mention picks move with their text and disappear when joined to a word", () => {
  const pick = { start: 0, token: "@Pip", id: "bot-pip" };
  for (const char of ["a", "1", "_", "界", "𠀀", "𝟙"]) {
    for (const side of ["left", "right"]) {
      state.writeRoomDraft("edit", "@Pip ", pick);
      state.writeRoomDraft("edit", "🌊 @Pip ");
      assert.deepEqual(view.get().roomPicks?.edit, [{ ...pick, start: 3 }]);
      const text = side === "left" ? `🌊 ${char}@Pip ` : `🌊 @Pip${char} `;
      state.writeRoomDraft("edit", text);
      assert.equal(view.get().roomPicks?.edit, undefined, text);
      state.writeRoomDraft("edit", "");
    }
  }
});

test("room and worker forms submit values, refresh on success and show refusals outside the card", async (t) => {
  const { VaultApproval, vaultFormOf } = await load("/src/components/multi-agent/WaitingCards.tsx");
  const input = { name: "Example", title: "Example", fields: [{ name: "key", label: "Key" }] };
  const calls = [];
  t.after(() => { delete answers.answer_vault_form; });
  for (const sessionId of ["room", "worker"]) {
    for (const values of [null, { key: "sample" }]) {
      const callId = sessionId + (values ? "-save" : "-dismiss");
      const approval = { sessionId, callId, tool: "request_secret_form", input };
      let refreshed = 0;
      const { props } = VaultApproval({ approval, form: vaultFormOf(approval), onChange: async () => { refreshed++; } });
      const expected = { conversation: sessionId, isRun: true, callId, values };
      answers.answer_vault_form = args => void calls.push(args);
      await props.onAnswer(values);
      assert.deepEqual(calls.splice(0), [expected]);
      assert.equal(refreshed, 1);

      const reason = "Already answered " + callId;
      answers.answer_vault_form = args => {
        calls.push(args);
        throw new Error(reason);
      };
      await assert.rejects(props.onAnswer(values), { message: reason });
      assert.deepEqual(calls.splice(0), [expected]);
      assert.equal(overlays.get().toast?.text, reason);
      assert.equal(refreshed, 1);
    }
  }
});
