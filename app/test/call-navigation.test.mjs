import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
globalThis.CSS = {};
globalThis.removeEventListener = () => {};
globalThis.AudioContext = class {
  static opened = 0;
  state = "running";
  constructor() {
    AudioContext.opened++;
  }
  async suspend() {}
  async resume() {}
  async close() {}
};
const chats = new Map();
answers.follow = ({ botId, updates }) => {
  chats.set(botId, updates);
  updates.onmessage({ kind: "opening", lastSeq: 0 });
};
answers.voice_status = () => ({ engine: { state: "ready" } });
answers.kokoro_installed = () => true;
const { core, currentBot, start, view } = await load("/src/ui/session.ts");
const { canSendAgain, selectBot, sendMessage, startVoiceChat, endVoiceChat, toggleMute } = await load("/src/ui/actions.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const { refusalInCall } = await load("/src/ui/bot-voices.ts");
const { changeVoice } = await load("/src/ui/voice.ts");
await start();
await settled();

for (const offlineCalls of [false, true]) {
  test(`a ${offlineCalls ? "local" : "standard"} call takes speech while the typed request is running`, async (t) => {
    const botId = currentBot().id;
    const chat = chats.get(botId);
    t.after(() => {
      endVoiceChat();
      chat.onmessage({ kind: "cleared" });
    });
    const sent = [], turns = [], ended = [];
    let mic;
    answers.send_message = (message) => void sent.push(message);
    answers.open_voice_call = ({ call }) => call.botId === botId ? "weather" : null;
    answers.start_voice_call = ({ events }) => { mic = events; return true; };
    answers.take_call_turn = ({ callId, turn }) => void turns.push([callId, turn.text]);
    answers.end_voice_call = ({ callId }) => void ended.push(callId);
    changeVoice({ model: "moonshine-tiny" });
    view.set({ prefs: { ...view.get().prefs, offlineCalls, picksModel: false } });
    sendMessage("Check my calendar");
    assert.deepEqual(sent.map(({ text }) => text), ["Check my calendar"]);
    const { turnId, text } = sent[0];
    const at = new Date().toISOString();
    chat.onmessage({ kind: "events", events: [{ kind: "turn_started", seq: 1, at, turnId, text }] });
    assert.ok(core.snapshot().status[botId]);
    assert.equal(canSendAgain(botId), false);

    startVoiceChat();
    if (!offlineCalls) {
      const dialog = overlays.get().dialogs.at(-1);
      assert.equal(dialog?.body.props.confirm, "Start call");
      dialog.body.props.onSubmit();
      overlays.set({ dialogs: [] });
    }
    await settled();
    assert.equal(view.get().callStatus, "Listening");
    mic.onmessage({ kind: "transcript", text: "What's the weather in New York?" });
    assert.deepEqual(turns, [["weather", "What's the weather in New York?"]]);
    // Exercise both completion orders.
    if (!offlineCalls) {
      endVoiceChat();
      assert.ok(core.snapshot().status[botId]);
    }
    chat.onmessage({ kind: "events", events: [{ kind: "turn_ended", seq: 2, at, turnId, status: "completed" }] });
    assert.equal(canSendAgain(botId), true);
    if (offlineCalls) {
      assert.equal(view.get().voiceChat?.botId, botId);
      endVoiceChat();
    }
    assert.deepEqual(ended, ["weather"]);
  });
}

test("switching chats during connection and speech keeps the original call and microphone", async (t) => {
  t.after(endVoiceChat);
  const bot = currentBot();
  const caller = bot.id;
  const other = core.snapshot().bots.find(bot => bot.id !== caller && !bot.hidden).id;
  const opened = [], starts = [], turns = [], stops = [], ended = [], spoken = [];
  let updates;
  const audio = Promise.withResolvers();
  answers.follow_voice_call = (request) => { updates = request.updates; };
  answers.speak_kokoro = ({ text }) => { spoken.push(text); return audio.promise; };
  answers.open_voice_call = ({ call }) => { opened.push(call.botId); return "original"; };
  answers.start_voice_call = (request) => { starts.push(request); return true; };
  answers.take_call_turn = ({ callId, turn }) => turns.push({ callId, ...turn });
  answers.stop_voice_call = ({ id }) => stops.push(id);
  answers.end_voice_call = ({ callId }) => ended.push(callId);
  changeVoice({ model: "moonshine-tiny" });
  view.set({ prefs: { ...view.get().prefs, offlineCalls: true } });
  startVoiceChat();
  assert.equal(view.get().callStatus, "Connecting");
  selectBot(other);
  await settled();
  assert.equal(view.get().callStatus, "Listening");
  const transcript = text => starts[0].events.onmessage({ kind: "transcript", text });
  transcript("How do I end call mode?");
  selectBot(caller);
  selectBot(other);
  changeVoice({ engine: "deepgram" });
  view.set({ prefs: { ...view.get().prefs, offlineCalls: false } });
  assert.match(refusalInCall(bot, { source: "xai" }), /Offline/);
  assert.equal(refusalInCall(currentBot(), { source: "xai" }), null);
  startVoiceChat();
  core.updateBot({ botId: caller, patch: { voice: { name: "Eve", source: "xai", id: "eve", speed: 1 } } });
  updates.onmessage({ kind: "say", turnId: turns[0].turnId, text: "My reply." });
  await settled();
  assert.deepEqual(spoken, ["My reply."], "an offline call keeps its local voice after a synced change");
  assert.deepEqual(opened, [caller]);
  assert.equal(starts.length, 1);
  assert.deepEqual(stops, []);
  assert.deepEqual(ended, []);
  transcript(" End call. ");
  assert.equal(view.get().voiceChat, null);
  transcript("Too late");
  endVoiceChat();
  audio.resolve([]);
  assert.deepEqual(turns.map(({ callId, text }) => [callId, text]), [["original", "How do I end call mode?"]]);
  assert.deepEqual(stops, [starts[0].id]);
  assert.deepEqual(ended, ["original"]);
  assert.equal(view.get().callStatus, "");
});

test("mute works while the call connects, and each fast click counts", async (t) => {
  t.after(endVoiceChat);
  const mutes = [], turns = [];
  const opening = Promise.withResolvers();
  let events;
  answers.follow_voice_call = () => {};
  answers.open_voice_call = () => "muted";
  answers.start_voice_call = (request) => { events = request.events; return opening.promise; };
  answers.mute_voice_call = ({ muted }) => { mutes.push(muted); };
  answers.take_call_turn = ({ turn }) => { turns.push(turn.text); };
  answers.stop_voice_call = answers.end_voice_call = () => {};
  const hear = (text) => events.onmessage({ kind: "transcript", text });
  view.set({ prefs: { ...view.get().prefs, offlineCalls: true } });
  changeVoice({ engine: "local", model: "moonshine-tiny" });
  selectBot(core.snapshot().bots.find((bot) => !bot.hidden).id);
  core.updateBot({ botId: currentBot().id, patch: { voice: { name: "Heart", source: "kokoro", id: "af_heart", speed: 1 } } });
  startVoiceChat();
  assert.equal(view.get().callStatus, "Connecting");
  toggleMute();
  assert.equal(view.get().voiceMuted, true);
  await settled();
  opening.resolve(true);
  await settled();
  assert.deepEqual(mutes, [true]);
  hear("purple walrus");
  toggleMute(); toggleMute(); toggleMute();
  assert.equal(view.get().voiceMuted, false);
  await settled();
  assert.deepEqual(mutes, [true, false, true, false]);
  hear("Hello");
  assert.deepEqual(turns, ["Hello"]);
});

/** Starts a standard call from its dialog, and records what the app asked the shell for. */
function dialOut(t, more = {}) {
  const asked = [], line = Promise.withResolvers(), session = Promise.withResolvers();
  const before = { ...answers };
  t.after(() => {
    endVoiceChat();
    overlays.set({ dialogs: [] });
    Object.assign(answers, before);
  });
  const note = (name, answer = () => null) => (args) => { asked.push(name); return answer(args); };
  Object.assign(answers, {
    prepare_voice_call: note("prepare"), release_voice_call: note("release"), voice_preflight: () => session.promise,
    open_voice_call: () => "call", start_voice_call: note("start", (request) => { line.events = request.events; return line.promise; }),
    stop_voice_call: () => null, end_voice_call: () => null, take_call_turn: note("turn"), ...more,
  });
  changeVoice({ engine: "local", model: "moonshine-tiny" });
  view.set({ prefs: { ...view.get().prefs, offlineCalls: false, readyCalls: false, picksModel: false } });
  startVoiceChat();
  const dialog = overlays.get().dialogs.at(-1);
  const close = () => { overlays.set({ dialogs: [] }); dialog.onClose?.(); };
  return { asked, line, session, close, confirm: () => { dialog.body.props.onSubmit(); close(); } };
}

test("the microphone opens with the click, and what is said waits for agentd", async (t) => {
  const { asked, line, session, confirm } = dialOut(t);
  confirm();
  assert.equal(view.get().callStatus, "Connecting");
  await settled();
  assert.ok(asked.includes("start"), "agentd has not answered yet");
  assert.equal(view.get().callStatus, "Connecting", "nobody can be heard before the microphone gives sound");
  line.resolve(true);
  await settled();
  assert.equal(view.get().callStatus, "Listening");
  line.events.onmessage({ kind: "transcript", text: "What's next?" });
  await settled();
  assert.ok(!asked.includes("turn"));
  session.resolve(null);
  await settled();
  assert.equal(asked.filter((name) => name === "turn").length, 1);
});

test("a call that agentd refuses ends, and closes the microphone", async (t) => {
  const stopped = [];
  const { line, session, confirm } = dialOut(t, { stop_voice_call: ({ id }) => stopped.push(id) });
  confirm();
  line.resolve(true);
  await settled();
  session.reject(new Error("No model"));
  await settled();
  assert.equal(view.get().voiceChat, null);
  assert.equal(stopped.length, 1);
});

test("the dialog loads what a call needs, and gives it back unless calls stay ready", async (t) => {
  const { asked, close } = dialOut(t);
  await settled();
  assert.deepEqual(asked, ["prepare"]);
  close();
  await settled();
  assert.deepEqual(asked, ["prepare", "release"]);
  view.set({ prefs: { ...view.get().prefs, readyCalls: true } });
  close();
  await settled();
  assert.deepEqual(asked, ["prepare", "release", "prepare"]);
});

test("the first call keeps the next ones ready, unless the user turned that off", async (t) => {
  for (const [before, after] of [[undefined, true], [false, false]]) {
    const { asked, line, session, confirm } = dialOut(t);
    view.set({ prefs: { ...view.get().prefs, readyCalls: before } });
    confirm();
    line.resolve(true);
    session.resolve(null);
    await settled();
    assert.equal(view.get().prefs.readyCalls, after);
    asked.length = 0;
    endVoiceChat();
    await settled();
    assert.deepEqual(asked, [after ? "prepare" : "release"]);
  }
});

test("the sound output is open before the click, because opening it blocks the page", async (t) => {
  const { line, confirm } = dialOut(t);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const { opened } = AudioContext;
  confirm();
  line.resolve(true);
  await settled();
  assert.equal(view.get().callStatus, "Listening");
  assert.equal(AudioContext.opened, opened);
});
