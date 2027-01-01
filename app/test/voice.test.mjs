import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.window = globalThis;
const { firstVoice, speechEngine } = await load("/src/core/voice/config.ts");
const { testMicrophone } = await load("/src/native/microphone-test.ts");
const { cancelActiveRecording, dictate, dictationLevels } = await load("/src/native/dictation.ts");

const settled = () => new Promise((resolve) => setImmediate(resolve));

let asked;
beforeEach(() => {
  asked = [];
  globalThis.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: (command, args) => new Promise((resolve, reject) => asked.push({ command, args, resolve, reject })),
  };
});
afterEach(() => {
  cancelActiveRecording();
  delete globalThis.__TAURI_INTERNALS__;
});

const commands = () => asked.map(({ command }) => command);
async function answer(command, how, value) {
  const request = asked.find((each) => each.command === command);
  assert.ok(request, `${command} was asked`);
  request[how](value);
  await settled();
}
function listen() {
  const heard = [];
  const dictation = dictate(speechEngine(firstVoice), ["usb"], {
    onPhase: (phase) => heard.push(phase),
    onText: (text) => heard.push({ text }),
    onTrouble: (trouble) => heard.push({ trouble }),
  });
  return { heard, dictation };
}

test("a dictation opens, listens, writes and gives its text", async () => {
  const { heard, dictation } = listen();
  await answer("start_dictation", "resolve");
  dictation.finish();
  dictation.finish();
  await settled();
  await answer("finish_dictation", "resolve", "Hello there");
  assert.deepEqual(heard, ["opening", "listening", "writing", null, { text: "Hello there" }]);
  assert.deepEqual(commands(), ["start_dictation", "finish_dictation"]);
  assert.equal(asked[1].args.id, asked[0].args.id);
  assert.deepEqual(asked[0].args.microphones, ["usb"]);
});

test("dictation clears the waveform on stop and ignores levels while transcribing", async () => {
  const { dictation } = listen();
  const { levels } = asked[0].args;
  levels.onmessage(0.12);
  await answer("start_dictation", "resolve");
  assert.equal(dictationLevels.get().history.at(-1), 0.12, "the first samples survive microphone startup");
  dictation.finish();
  levels.onmessage(0.5);
  assert.ok(dictationLevels.get().history.every((sample) => sample === 0));
  await settled();
  await answer("finish_dictation", "resolve", "Done");
});

test("a page that is loaded again does not repeat the number of a dictation", async () => {
  const { dictate: reloaded } = await load("/src/native/dictation.ts?again");
  listen();
  reloaded(speechEngine(firstVoice), ["usb"], { onPhase() {}, onText() {}, onTrouble() {} }).cancel();
  const [first, second] = asked.filter(({ command }) => command === "start_dictation").map(({ args }) => args.id);
  assert.notEqual(first, second);
});

test("finishing before the microphone is open waits for it", async () => {
  const { heard, dictation } = listen();
  dictation.finish();
  await settled();
  assert.deepEqual(commands(), ["start_dictation"]);
  await answer("start_dictation", "resolve");
  await answer("finish_dictation", "resolve", "Quick");
  assert.deepEqual(heard, ["opening", "writing", null, { text: "Quick" }]);
});

test("a microphone that cannot open, and a transcription that fails, are each told once", async () => {
  const closed = listen();
  await answer("start_dictation", "reject", { kind: "refused", message: "No recorder was found" });
  closed.dictation.finish();
  await settled();
  assert.deepEqual(closed.heard, ["opening", null, { trouble: "No recorder was found" }]);

  asked = [];
  const crashed = listen();
  await answer("start_dictation", "resolve");
  crashed.dictation.finish();
  await settled();
  await answer("finish_dictation", "reject", { message: "The transcription failed" });
  assert.deepEqual(crashed.heard, ["opening", "listening", "writing", null, { trouble: "The transcription failed" }]);
});

test("nothing is told after a cancel, and the shell closes the microphone", async () => {
  const early = listen();
  early.dictation.cancel();
  assert.deepEqual(commands(), ["start_dictation", "cancel_dictation"], "a microphone that is slow to open is stopped at once");
  await answer("start_dictation", "resolve");
  assert.deepEqual([early.heard, commands()], [["opening", null], ["start_dictation", "cancel_dictation", "cancel_dictation"]]);

  asked = [];
  const hasty = listen();
  hasty.dictation.finish();
  hasty.dictation.cancel();
  await answer("start_dictation", "resolve");
  assert.deepEqual([hasty.heard, commands()], [["opening", "writing", null], ["start_dictation", "cancel_dictation", "cancel_dictation"]]);

  asked = [];
  const late = listen();
  await answer("start_dictation", "resolve");
  late.dictation.finish();
  await settled();
  late.dictation.cancel();
  await answer("finish_dictation", "resolve", "Too late");
  assert.deepEqual([late.heard, commands()], [["opening", "listening", "writing", null], ["start_dictation", "finish_dictation", "cancel_dictation"]]);
});

test("a new dictation ends the one before it, and the old one can no longer end the new one", async () => {
  const first = listen();
  await answer("start_dictation", "resolve");
  const second = listen();
  assert.deepEqual(first.heard, ["opening", "listening", null]);
  first.dictation.cancel();
  first.dictation.finish();
  asked.at(-1).resolve();
  await settled();
  assert.deepEqual(second.heard, ["opening", "listening"]);
  assert.deepEqual(commands(), ["start_dictation", "cancel_dictation", "start_dictation"]);
  cancelActiveRecording();
  assert.deepEqual(second.heard, ["opening", "listening", null]);
});

test("a dictation is written by itself after five minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { heard } = listen();
  await answer("start_dictation", "resolve");
  t.mock.timers.tick(5 * 60_000);
  await settled();
  await answer("finish_dictation", "resolve", "A long story");
  assert.deepEqual(heard, ["opening", "listening", "writing", null, { text: "A long story" }]);
});

function hearMyself(context) {
  globalThis.AudioContext = context;
  const heard = [];
  const microphoneTest = testMicrophone(["usb"], {
    onStep: (step) => heard.push(step?.step === "recording" ? step.seconds : (step?.step ?? null)),
    onTrouble: (trouble) => heard.push({ trouble }),
  });
  return { heard, microphoneTest };
}

class Speaker {
  static played = [];
  destination = "speaker";
  createBufferSource() {
    return { connect() {}, addEventListener: (_, ended) => { this.ended = ended; }, start: () => { Speaker.played.push(this); } };
  }
  async decodeAudioData(wav) { this.wav = wav; }
  async close() { this.isClosed = true; }
}

test("a microphone test records ten seconds, plays them back and asks nobody to write them", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Speaker.played = [];
  const { heard } = hearMyself(Speaker);
  await answer("start_microphone_test", "resolve");
  for (let second = 0; second < 10; second++) {
    t.mock.timers.tick(1000);
    await settled();
  }
  assert.deepEqual(asked[0].args.microphones, ["usb"]);
  const wav = new ArrayBuffer(8);
  await answer("finish_microphone_test", "resolve", wav);
  const [speaker] = Speaker.played;
  assert.equal(speaker.wav, wav);
  assert.equal(heard.at(-1), "playing");
  speaker.ended();
  await settled();
  assert.deepEqual(heard, ["opening", 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, "loading", "playing", null]);
  assert.ok(speaker.isClosed);
  assert.deepEqual(commands(), ["start_microphone_test", "finish_microphone_test"]);
});

test("a microphone test can be shortened, and hiding the window closes the microphone", async () => {
  Speaker.played = [];
  const short = hearMyself(Speaker);
  await answer("start_microphone_test", "resolve");
  short.microphoneTest.next();
  await settled();
  await answer("finish_microphone_test", "resolve", new ArrayBuffer(8));
  short.microphoneTest.next();
  await settled();
  assert.deepEqual(short.heard, ["opening", 0, "loading", "playing", null]);

  asked = [];
  const left = hearMyself(Speaker);
  cancelActiveRecording();
  left.microphoneTest.cancel();
  await answer("start_microphone_test", "resolve");
  assert.deepEqual([left.heard, commands()], [["opening", null], ["start_microphone_test", "cancel_dictation", "cancel_dictation"]]);

  asked = [];
  const broken = hearMyself(Speaker);
  await answer("start_microphone_test", "reject", { message: "No recorder was found" });
  assert.deepEqual(broken.heard, ["opening", null, { trouble: "No recorder was found" }]);
});
