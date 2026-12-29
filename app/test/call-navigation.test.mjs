import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}) });
globalThis.CSS = {};
globalThis.removeEventListener = () => {};
globalThis.AudioContext = class {
  state = "running";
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
const { canSendAgain, selectBot, sendMessage, startVoiceChat, endVoiceChat } = await load("/src/ui/actions.ts");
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
