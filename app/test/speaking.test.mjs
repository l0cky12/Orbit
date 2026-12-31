import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.window = globalThis;
const { speak } = await load("/src/native/speaking.ts");

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

let heard;
const events = {
  onPassage: (index) => heard.push(index),
  onEnd: () => heard.push("end"),
  onTrouble: (trouble) => heard.push({ trouble }),
};

let queue;
let state;
let asked;
let sources;
beforeEach(() => {
  heard = [];
  queue = [];
  asked = [];
  sources = [];
  state = { paused: false, voices: [{ lang: "en-US", localService: true }], context: "running", loud: 0.25 };
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
  globalThis.speechSynthesis = Object.assign(new EventTarget(), {
    getVoices: () => state.voices,
    speak: (utterance) => queue.push(utterance),
    cancel() {
      const dropped = queue.splice(0);
      dropped.forEach((utterance) => utterance.onerror?.({ error: "canceled" }));
    },
    pause: () => (state.paused = true),
    resume: () => (state.paused = false),
  });
  globalThis.AudioContext = class {
    destination = {};
    get state() {
      return state.context;
    }
    resume = async () => {};
    suspend = async () => {};
    close = async () => (state.context = "closed");
    createBuffer = (_, length, sampleRate) => {
      const data = new Float32Array(length);
      return { length, sampleRate, duration: length / sampleRate, getChannelData: () => data, get samples() { return [...data]; } };
    };
  };
  globalThis.AudioBufferSourceNode = class {
    constructor(_, { buffer, playbackRate }) {
      this.playbackRate = playbackRate;
      this.buffer = buffer;
    }
    connect() {}
    start(_, skipped) {
      this.skipped = skipped;
      sources.push(this);
    }
  };
  globalThis.AnalyserNode = class {
    connect() {}
    getFloatTimeDomainData(samples) {
      samples.forEach((_, at) => (samples[at] = at % 2 ? state.loud : -state.loud));
    }
  };
  globalThis.__TAURI_INTERNALS__ = {
    invoke: (_, { text }) => new Promise((resolve, reject) => asked.push({ text, resolve, reject })),
  };
});
afterEach(() => delete globalThis.__TAURI_INTERNALS__);

test("the computer reads each passage in order at the speed of the Bot", async () => {
  speak("system", ["One.", "Two."], 1.5, events);
  await settled();
  for (const text of ["One.", "Two."]) {
    const [utterance, ...rest] = queue.splice(0);
    assert.deepEqual([utterance.text, utterance.rate, rest.length], [text, 1.5, 0]);
    utterance.onstart();
    utterance.onend();
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    assert.equal(queue.length, 0, "WebKitGTK never ends an utterance that starts inside the end event");
    await settled();
  }
  assert.deepEqual(heard, [0, 1, "end"]);
});

test("a stop is silent, and the next text is not left paused", async () => {
  const speaking = speak("system", ["One."], 1, events);
  await settled();
  speaking.pause();
  speaking.stop();
  assert.deepEqual(heard, []);
  assert.equal(queue.length, 0);
  assert.equal(state.paused, false);
});

test("a computer without a voice says so instead of a silent reading", async () => {
  state.voices = [];
  speak("system", ["One."], 1, events);
  speechSynthesis.dispatchEvent(new Event("voiceschanged"));
  await settled();
  assert.match(heard[0].trouble, /found no voice on this computer/);
  assert.equal(queue.length, 0);
});

test("a voice that works over the network is never used", async () => {
  const local = { lang: "de-DE", localService: true };
  state.voices = [{ lang: navigator.language, localService: false, default: true }, local];
  speak("system", ["One."], 1, events);
  await settled();
  assert.deepEqual(queue.map(({ voice }) => voice), [local]);
});

test("the voices of WebKitGTK are used, although it does not call them local", async (t) => {
  const agent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
  t.mock.getter(navigator, "userAgent", () => agent);
  const kal = { lang: "en-US", localService: false, default: true };
  state.voices = [kal];
  speak("system", ["One."], 1, events);
  await settled();
  assert.deepEqual(queue.map(({ voice }) => voice), [kal]);
});

test("a webview without speech says so and can still be stopped", () => {
  delete globalThis.speechSynthesis;
  const speaking = speak("system", ["One."], 1, events);
  speaking.stop();
  assert.equal(heard.length, 1);
  assert.match(heard[0].trouble, /found no voice on this computer/);
});

test("a hosted voice is asked for one passage ahead and plays them in order", async () => {
  speak("xai", ["One.", "Two.", "Three."], 1, events);
  await settled();
  assert.deepEqual(asked.map(({ text }) => text), ["One."]);
  asked[0].resolve(new Int16Array([0, 16_384, -32_768]).buffer);
  await settled();
  assert.deepEqual(asked.map(({ text }) => text), ["One.", "Two."]);
  assert.deepEqual(sources[0].buffer.samples, [0, 0.5, -1]);
  asked[1].resolve(new ArrayBuffer(2));
  await settled();
  assert.deepEqual(heard, [0]);
  sources[0].onended();
  await settled();
  asked[2].resolve(new ArrayBuffer(2));
  sources[1].onended();
  await settled();
  sources[2].onended();
  await settled();
  assert.deepEqual(heard, [0, 1, 2, "end"]);
});

test("a pause before the sound arrives holds the passage and the next request until it goes on", async () => {
  const speaking = speak("xai", ["One.", "Two."], 1, events);
  speaking.pause();
  asked[0].resolve(new ArrayBuffer(2));
  await settled();
  assert.deepEqual([heard, asked.length, sources.length], [[], 1, 0]);
  speaking.resume();
  await settled();
  assert.deepEqual([heard, asked.length, sources.length], [[0], 2, 1]);
  const stopped = speak("xai", ["One.", "Two."], 1, events);
  stopped.pause();
  asked[2].resolve(new ArrayBuffer(2));
  stopped.stop();
  await settled();
  assert.deepEqual([heard, asked.length, sources.length], [[0], 3, 1]);
});

test("samples that arrive as a JSON array are played too", async () => {
  speak("xai", ["One."], 1, events);
  await settled();
  asked[0].resolve([0, 64, 0, 128]);
  await settled();
  assert.deepEqual(sources[0].buffer.samples, [0.5, -1]);
});

test("a hosted voice that fails says why, and one that is stopped asks for nothing more", async () => {
  speak("gemini", ["One."], 1, events);
  asked[0].reject({ kind: "refused", message: "gemini has no API key" });
  await settled();
  assert.deepEqual(heard, [{ trouble: "gemini has no API key" }]);
  const speaking = speak("gemini", ["One.", "Two."], 1, events);
  speaking.stop();
  asked[1].resolve(new ArrayBuffer(2));
  await settled();
  assert.equal(asked.length, 2);
  assert.equal(sources.length, 0);
});

test("a sound output that does not start is reported", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  state.context = "suspended";
  const Context = globalThis.AudioContext;
  globalThis.AudioContext = class extends Context {
    resume = () => new Promise(() => {});
  };
  speak("xai", ["One."], 1, events);
  t.mock.timers.tick(3_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(heard[0].trouble, /could not start the sound/);
});

function localAudio(rate, length) {
  const data = new ArrayBuffer(4 + length * 2);
  new DataView(data).setUint32(0, rate, true);
  return data;
}

test("local voices generate at the chosen speed without shifting playback pitch", async () => {
  const calls = [];
  globalThis.__TAURI_INTERNALS__.invoke = async (name, args) => {
    calls.push([name, args]);
    return localAudio(24_000, 2);
  };
  speak("kokoro", ["Hello."], 1.4, events, { pack: "kokoro", voice: "bf_emma" });
  await settled();
  assert.deepEqual(calls, [["speak_kokoro", { text: "Hello.", request: calls[0][1].request, speed: 1.4, pack: "kokoro", voice: "bf_emma" }]]);
  assert.equal(sources[0].playbackRate, 1);
  assert.equal(sources[0].buffer.sampleRate, 24_000);
  assert.deepEqual(sources[0].buffer.samples, [0, 0]);
  sources[0].onended();
  await settled();
  assert.deepEqual(heard, [0, "end"]);
});

test("the selected local model never falls back to a hosted voice", async () => {
  const calls = [];
  globalThis.__TAURI_INTERNALS__.invoke = async (name, args) => {
    calls.push([name, args]);
    throw new Error("Install Piper");
  };
  speak("kokoro", ["Hello."], 1, events, { pack: "piper", voice: "kristin" });
  await settled();
  assert.deepEqual(calls, [["speak_kokoro", { text: "Hello.", request: calls[0][1].request, speed: 1, pack: "piper", voice: "kristin" }]]);
  assert.deepEqual(heard, [{ trouble: "Install Piper" }]);
});

test("Piper uses its native sample rate and never shifts pitch by changing the playback rate", async () => {
  speak("kokoro", ["Test."], 1.2, events, { pack: "piper", voice: "kristin" });
  asked[0].resolve(localAudio(22_050, 1200));
  await settled();
  assert.equal(sources[0].buffer.sampleRate, 22_050);
  assert.equal(sources[0].playbackRate, 1);
  sources[0].onended();
  await settled();
});

test("an interruption cancels only the pending local passage and clamps older bot speeds", async () => {
  const calls = [];
  globalThis.__TAURI_INTERNALS__.invoke = async (name, args) => {
    calls.push([name, args]);
    if (args.text === "Two.") return new Promise(() => {});
    return localAudio(24_000, 2);
  };
  const playback = speak("kokoro", ["One.", "Two."], 2, events);
  await settled();
  playback.stop();
  assert.equal(calls[0][1].speed, 1.5);
  assert.notEqual(calls[0][1].request, calls[1][1].request);
  assert.deepEqual(calls[2], ["cancel_kokoro_speech", { request: calls[1][1].request }]);
  state.context = "running";
  speak("kokoro", ["Again."], 0.5, events);
  await settled();
  assert.equal(calls[3][1].speed, 0.7);
  assert.deepEqual(heard, [0, 0]);
});

test("a missing pack opens recovery independently of the wording of its error", async () => {
  let failure;
  speak("kokoro", ["Hello."], 1, { ...events, onTrouble: (...args) => { failure = args; } });
  asked[0].reject({ kind: "missing", message: "Voice files were moved." });
  await settled();
  assert.deepEqual(failure, ["Voice files were moved.", true]);
});

test("only fixed previews replay from memory, keyed by model, speaker and speed", async () => {
  const { SAMPLE_LINE } = await load("/src/core/voice/voices.ts");
  const calls = [];
  let installed = true;
  globalThis.__TAURI_INTERNALS__.invoke = async (command) => {
    calls.push(command);
    if (command === "kokoro_installed") return installed;
    if (command === "speak_kokoro") return localAudio(24_000, 24_000);
  };
  const preview = async (pack, voice, speed = 1, line = SAMPLE_LINE) => {
    state.context = "running";
    speak("kokoro", [line], speed, events, { pack, voice, sample: true });
    await settled();
    sources.at(-1)?.onended();
    await settled();
  };
  await preview("paradee", "am_puck");
  await preview("paradee", "bm_fable");
  await preview("kokoro", "am_puck");
  await preview("paradee", "am_puck", 1.3);
  assert.equal(calls.filter((c) => c === "speak_kokoro").length, 4);
  calls.length = 0;
  await preview("paradee", "am_puck");
  assert.deepEqual(calls, ["kokoro_installed"]);
  assert.equal(sources.length, 5);
  await preview("paradee", "am_puck", 1, "Private.");
  await preview("paradee", "am_puck", 1, "Private.");
  assert.deepEqual(calls.slice(1), ["speak_kokoro", "speak_kokoro"]);
  installed = false;
  await preview("paradee", "am_puck");
  assert.equal(sources.length, 7);
  assert.match(heard.at(-1).trouble, /no longer installed/);
});

test("preview reports preparation time and duration at the native sample rate", async () => {
  let timing;
  speak("kokoro", ["Sample."], 1, { ...events, onReady: (...args) => { timing = args; } }, { pack: "piper", voice: "kristin" });
  asked[0].resolve(localAudio(22_050, 22_050));
  await settled();
  assert.ok(timing[0] >= 0);
  assert.equal(timing[1], 1);
});

test("only the start of the first local passage skips silence, keeping 30 ms before speech", async () => {
  const clip = localAudio(44_100, 44_100);
  new DataView(clip).setInt16(4 + 4410 * 2, -5000, true);
  speak("kokoro", ["Hello.", "Again."], 1, events);
  asked[0].resolve(clip);
  await settled();
  assert.ok(Math.abs(sources[0].skipped - 0.07) < 0.0001);
  asked[1].resolve(clip);
  sources[0].onended();
  await settled();
  assert.equal(sources[1].skipped, 0);
});

test("local playback uses the rate supplied by the worker even for a new voice", async () => {
  speak("kokoro", ["Hello."], 1, events, { pack: "kitten", voice: "Luna" });
  const data = localAudio(16_000, 2);
  new DataView(data).setInt16(4, -16_384, true);
  asked[0].resolve([...new Uint8Array(data)]);
  await settled();
  assert.equal(sources[0].buffer.sampleRate, 16_000);
  assert.deepEqual(sources[0].buffer.samples, [-0.5, 0]);
});

test("truncated or invalid local audio never starts playback", async () => {
  for (const data of [new ArrayBuffer(3), new ArrayBuffer(4), new ArrayBuffer(7), localAudio(0, 2)]) {
    state.context = "running";
    speak("kokoro", ["Hello."], 1, events);
    asked.at(-1).resolve(data);
    await settled();
    assert.match(heard.at(-1).trouble, /audio/);
  }
  assert.equal(sources.length, 0);
});

const { liveVoice } = await load("/src/native/live-speaking.ts");

/** One second of sound for each clip, after a tenth of a second of silence. */
const EVE = { source: "xai", id: "eve", name: "Eve", speed: 1 };
function openLive(voice = EVE) {
  const bot = { voice };
  let now = 0;
  const parts = [];
  globalThis.AudioContext = class extends globalThis.AudioContext {
    get currentTime() {
      return now;
    }
  };
  const placed = [];
  globalThis.AudioBufferSourceNode = class {
    constructor(_, { playbackRate }) {
      this.rate = playbackRate;
    }
    connect() {}
    start(from, skipped) {
      placed.push({ rate: this.rate, from: Number(from.toFixed(2)), skipped: Number(skipped.toFixed(2)), node: this });
    }
    stop() {
      this.isStopped = true;
    }
  };
  const second = () => Int16Array.from({ length: 24_000 }, (_, index) => (index < 2_400 ? 0 : 5_000)).buffer;
  globalThis.window.__TAURI_INTERNALS__ = {
    transformCallback: (run) => {
      parts.push(run);
      return parts.length;
    },
    unregisterCallback() {},
    invoke: async (command, input) => {
      asked.push([command, input]);
      return command === "stream_speech" ? new Promise((resolve) => Object.assign(asked.at(-1), { finish: resolve })) : undefined;
    },
  };
  const changes = [];
  const live = liveVoice(() => bot.voice, { onChange: () => changes.push(1), onTrouble: (trouble) => heard.push({ trouble }) });
  let index = 0;
  const deliver = () => parts.at(-1)({ message: second(), index: index++ });
  return { bot, voice: live, placed, deliver, move: (time) => (now = time), nextClip: () => { index = 0; asked.at(-1).finish(); } };
}

test("a call plays each part as it arrives, skips the silence before an answer, and keeps the pauses inside it", async () => {
  const { voice, placed, deliver, nextClip } = openLive();
  voice.say(["Yes, I can hear you.", "What do you need?"]);
  await settled();
  assert.deepEqual(asked.map(([, { text }]) => text), ["Yes, I can hear you."]);
  deliver();
  deliver();
  assert.deepEqual(placed.map(({ from, skipped }) => [from, skipped]), [[0.02, 0.07], [0.95, 0]]);
  nextClip();
  await settled();
  assert.equal(asked.at(-1)[1].text, "What do you need?");
  assert.ok(voice.isBusy);
  voice.close();
});

test("cutting a call's voice stops the sound and tells how much was heard", async () => {
  const { voice, placed, deliver, move, nextClip } = openLive();
  assert.equal(voice.cut(), null);
  voice.say(["One two three four."]);
  await settled();
  deliver();
  assert.equal(voice.wasHeard, false);
  nextClip();
  await settled();
  move(0.5);
  assert.ok(voice.wasHeard);
  assert.equal(voice.cut(), "One two");
  assert.ok(placed[0].node.isStopped);
  assert.equal(voice.isBusy, false);
  voice.next();
  assert.equal(voice.wasHeard, false);
  voice.close();
});

test("a call speaks with the voice and speed of the Bot, and a new voice waits for the next answer", async () => {
  const { bot, voice, placed, deliver, nextClip } = openLive({ source: "deepgram", id: "aura-2-zeus-en", name: "Zeus", speed: 1.2 });
  voice.say(["One.", "Two."]);
  await settled();
  deliver();
  assert.equal(placed[0].rate, 1.2);
  bot.voice = { source: "kokoro", id: "bm_george", name: "George", speed: 0.9 };
  nextClip();
  await settled();
  deliver();
  nextClip();
  assert.deepEqual(asked.map(([command, { provider, voice: id, text }]) => [command, provider, id, text]), [
    ["stream_speech", "deepgram", "aura-2-zeus-en", "One."], ["stream_speech", "deepgram", "aura-2-zeus-en", "Two."],
  ]);
  voice.cut();
  voice.next();
  voice.say(["Three."]);
  await settled();
  const [command, { pack, voice: id, speed }] = asked.at(-1);
  assert.deepEqual([command, pack, id, speed], ["speak_kokoro", "kokoro", "bm_george", 0.9]);
  voice.close();
});

test("a call tells how loud its voice is while it plays, and the voice of this computer does not", async () => {
  const { bot, voice, deliver } = openLive();
  assert.equal(voice.level(), 0);
  voice.say(["One two three four."]);
  await settled();
  assert.equal(voice.level(), 0);
  deliver();
  assert.ok(Math.abs(voice.level() - 0.25) < 1e-6);
  voice.pause();
  assert.equal(voice.level(), 0);
  voice.resume();
  voice.cut();
  assert.equal(voice.level(), 0);
  bot.voice = { source: "system", id: "system", name: "System voice", speed: 1 };
  voice.next();
  voice.say(["From this computer."]);
  assert.equal(voice.level(), null);
  voice.close();
});

test("a call can change to the voice of this computer and back", async () => {
  const { bot, voice } = openLive({ source: "system", id: "system", name: "System voice", speed: 1.1 });
  voice.say(["From this computer."]);
  await settled();
  assert.deepEqual(queue.map(({ text, rate }) => [text, rate]), [["From this computer.", 1.1]]);
  assert.equal(asked.length, 0);
  assert.ok(voice.isBusy);
  bot.voice = EVE;
  voice.cut();
  voice.next();
  voice.say(["From the service."]);
  await settled();
  assert.deepEqual(asked.map(([command, { voice: id }]) => [command, id]), [["stream_speech", "eve"]]);
  voice.close();
});
