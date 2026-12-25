import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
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
  state = { paused: false, voices: [{}], context: "running" };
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
    createBuffer = (_, length) => ({ length, copyToChannel(samples) { this.samples = [...samples]; } });
  };
  globalThis.AudioBufferSourceNode = class {
    constructor(_, { buffer }) {
      this.buffer = buffer;
    }
    connect() {}
    start() {
      sources.push(this);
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
  assert.deepEqual(queue.map(({ text, rate }) => [text, rate]), [["One.", 1.5], ["Two.", 1.5]]);
  for (const utterance of [...queue]) {
    utterance.onstart();
    utterance.onend();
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
