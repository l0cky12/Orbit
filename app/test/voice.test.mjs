import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
globalThis.window = globalThis;
const { downloadCommand, firstVoice, localEngine } = await load("/src/core/voice/config.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");
const { cancelActiveDictation, dictate } = await load("/src/native/dictation.ts");

const reopened = (prefs) => parseView(JSON.parse(JSON.stringify({ ...firstView, prefs }))).prefs;
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Holds each command until the test answers it. */
let asked;
beforeEach(() => {
  asked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: (command, args) => new Promise((resolve, reject) => asked.push({ command, args, resolve, reject })),
  };
});
afterEach(() => delete globalThis.__TAURI_INTERNALS__);

const commands = () => asked.map(({ command }) => command);
async function answer(command, how, value) {
  const request = asked.find((each) => each.command === command);
  assert.ok(request, `${command} was asked`);
  request[how](value);
  await settled();
}
function listen() {
  const heard = [];
  const dictation = dictate(localEngine(firstVoice), {
    onPhase: (phase) => heard.push(phase),
    onText: (text) => heard.push({ text }),
    onTrouble: (trouble) => heard.push({ trouble }),
  });
  return { heard, dictation };
}

test("voice settings survive a restart, and settings from before they existed still load", () => {
  const voice = { ...firstVoice, engine: "local", model: "custom", modelPath: "/models/mine.bin", programPath: "/opt/whisper-cli" };
  assert.deepEqual(reopened({ ...firstView.prefs, voice }).voice, voice);
  assert.equal("voice" in reopened(firstView.prefs), false);
});

test("the engine holds only what the chosen runtime needs", () => {
  const typed = { ...firstVoice, modelPath: " /models/mine.bin ", programPath: " /opt/whisper-cli ", serverUrl: " http://127.0.0.1:8080/inference ", serverModel: " large " };
  assert.deepEqual(localEngine(typed), { runtime: "whisper", program: "/opt/whisper-cli", model: { size: "base" } });
  assert.deepEqual(localEngine({ ...typed, model: "custom" }), { runtime: "whisper", program: "/opt/whisper-cli", model: { file: "/models/mine.bin" } });
  assert.deepEqual(localEngine({ ...typed, runtime: "server" }), { runtime: "server", address: "http://127.0.0.1:8080/inference", model: "large" });
});

test("the download command keeps a folder with a space and a quote in one argument", () => {
  assert.match(downloadCommand("tiny", "/home/o'neil/my models"), / -o ('\/home\/o'\\''neil\/my models\/ggml-tiny\.bin')\.part https:\/\/\S+\/ggml-tiny\.bin && mv \1\.part \1$/);
});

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
  await answer("start_dictation", "resolve");
  assert.deepEqual([early.heard, commands()], [["opening", null], ["start_dictation", "cancel_dictation"]]);

  asked = [];
  const hasty = listen();
  hasty.dictation.finish();
  hasty.dictation.cancel();
  await answer("start_dictation", "resolve");
  assert.deepEqual([hasty.heard, commands()], [["opening", "writing", null], ["start_dictation", "cancel_dictation"]]);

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
  assert.deepEqual(commands(), ["start_dictation", "start_dictation", "cancel_dictation"]);
  cancelActiveDictation();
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
