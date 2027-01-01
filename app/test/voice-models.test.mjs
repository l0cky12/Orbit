import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.window = globalThis;
globalThis.document = { getElementById: () => ({}), querySelectorAll: () => [] };
globalThis.requestAnimationFrame = () => 0;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const { MODELS, modelOf } = await load("/src/core/voice/catalog.ts");
const { fit, recommend } = await load("/src/core/voice/recommend.ts");
const { moveMicrophone, rankMicrophones } = await load("/src/core/voice/microphones.ts");
const { firstVoice, speechEngine } = await load("/src/core/voice/config.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");
const { dictate } = await load("/src/native/dictation.ts");
const { cancelDownload, changeVoice, downloadAndChoose, downloads, useExisting, voiceOf } = await load("/src/ui/voice.ts");

const shell = JSON.parse(readFileSync(new URL("./voice-shell.json", import.meta.url), "utf8"));
const reopened = (voice) => parseView(JSON.parse(JSON.stringify({ ...firstView, prefs: { ...firstView.prefs, voice } }))).prefs.voice;

test("voice settings survive a restart", () => {
  const voice = { ...firstVoice, engine: "elevenlabs", model: "parakeet-v3", language: "de", microphones: [{ id: "usb", name: "Desk" }] };
  assert.deepEqual(reopened(voice), voice);
  assert.equal(reopened(undefined), undefined);
});

test("settings from before this page open as Local, and go on with the model that the user had set up", () => {
  const { microphones: _, ...kept } = { ...firstVoice, language: "de", modelPath: "/models/mine.bin", whisperPath: "/opt/whisper-cli" };
  const old = { ...kept, engine: "local", sherpaPath: "/opt/sherpa" };
  const expected = { ...kept, engine: "local", microphones: [] };
  const opens = (model, changes) => assert.deepEqual(reopened({ ...old, model }), { ...expected, ...changes }, model);
  assert.deepEqual(reopened({ ...old, engine: "builtin", model: "base" }), { ...expected, model: "" }, "Local was never chosen");
  opens("base", { model: "file", modelPath: "ggml-base.bin" });
  opens("large-q5", { model: "file", modelPath: "ggml-large-v3-q5_0.bin" });
  opens("voxtral-mini", { model: "server", serverUrl: "http://127.0.0.1:8000/v1/audio/transcriptions", serverModel: "mistralai/Voxtral-Mini-3B-2507" });
  opens("parakeet-v3", { model: "parakeet-v3" });
  opens("file", { model: "file" });
  opens("turbo-coreml", { model: "" });
});

test("an engine or a model that Skydocked no longer has does not lose the other settings", () => {
  assert.deepEqual(reopened({ ...firstVoice, engine: "gone", model: "gone", serverModel: "mine" }), { ...firstVoice, serverModel: "mine" });
  assert.equal(reopened({ ...firstVoice, model: "base" }).model, "base", "the new model with an old name");
});

test("the shell gets each kind of engine in the form that its own tests read", () => {
  const own = { ...firstVoice, modelPath: " /models/mine.bin", whisperPath: "/opt/whisper-cli", serverUrl: "http://127.0.0.1:9000/v1/audio/transcriptions ", serverModel: "mine" };
  assert.deepEqual({
    base: speechEngine({ ...firstVoice, model: "base", language: "de" }),
    "canary-180m": speechEngine({ ...firstVoice, model: "canary-180m", language: "de" }),
    file: speechEngine({ ...own, model: "file" }),
    server: speechEngine({ ...own, model: "server" }),
    deepgram: speechEngine({ ...own, model: "base", engine: "deepgram" }),
  }, shell.engines);
});

const computer = (cores, gigabytes) => ({ ...shell.hardware, cores, memory: gigabytes * 1000 });
const best = (hardware, locale = "en-US") => recommend(hardware, locale)?.id;

test("the recommendation follows the memory, the processor and the language", () => {
  assert.equal(best(computer(16, 32)), "parakeet-v3");
  assert.equal(best(computer(4, 2)), "canary-180m");
  assert.equal(best(computer(4, 1)), "moonshine-base");
  assert.equal(best(computer(16, 32), "ja-JP"), "small");
  assert.equal(best(computer(2, 32), "ja-JP"), "base");
  assert.equal(best(computer(4, 0)), "parakeet-v3", "a system that does not tell its memory still gets one");
  for (const [cores, memory] of [[2, 1], [2, 4], [8, 8], [64, 256]]) {
    const hardware = computer(cores, memory);
    assert.ok("speed" in fit(modelOf(best(hardware)), hardware), `the pick for ${cores} cores and ${memory} GB runs there`);
  }
});

test("a model that needs more memory says how much", () => {
  assert.match(fit(modelOf("turbo"), computer(8, 4)).reason, /5 GB of memory/);
  assert.deepEqual(fit(modelOf("turbo"), computer(8, 8)), { speed: "Slow" });
});

test("the first connected microphone is used, and a missing one keeps its place", () => {
  const [desk, headset, laptop] = ["desk", "headset", "laptop"].map((id) => ({ id, name: id }));
  const states = (ranked) => ranked.map(({ id, state }) => `${id} ${state}`);
  assert.deepEqual(states(rankMicrophones([], [laptop, desk])), ["laptop in-use", "desk connected"]);
  const ranked = rankMicrophones([headset, desk], [laptop, desk]);
  assert.deepEqual(states(ranked), ["headset missing", "desk in-use", "laptop connected"]);
  assert.deepEqual(moveMicrophone(ranked, 2, -1), [headset, laptop, desk]);
  assert.deepEqual(moveMicrophone(ranked, 0, 1), [desk, headset, laptop]);
});

const settled = () => new Promise((resolve) => setImmediate(resolve));
let asked;
let progress;
beforeEach(() => {
  asked = [];
  changeVoice(firstVoice);
  downloads.set({ running: null, trouble: null });
  globalThis.__TAURI_INTERNALS__ = {
    transformCallback: (tell) => {
      let index = 0;
      progress = (message) => tell({ index: index++, message });
      return 1;
    },
    invoke: (command, args) => new Promise((resolve, reject) => asked.push({ command, args, resolve, reject })),
  };
});
afterEach(() => delete globalThis.__TAURI_INTERNALS__);

test("Use downloads the model, shows how far it is, and then chooses it", async () => {
  const done = downloadAndChoose("moonshine-tiny");
  assert.deepEqual([asked[0].command, asked[0].args.id], ["download_model", "moonshine-tiny"]);
  assert.equal(voiceOf().model, "", "a model is not in use before it is here");
  progress({ done: 5, total: 10 });
  assert.deepEqual(downloads.get().running, { id: "moonshine-tiny", done: 5, total: 10, isCancelled: false });
  void downloadAndChoose("base");
  assert.equal(asked.length, 1, "one download at a time");
  asked[0].resolve();
  await done;
  assert.deepEqual([voiceOf().model, downloads.get()], ["moonshine-tiny", { running: null, trouble: null }]);
});

test("a finished download does not replace a model that was chosen in the meantime", async () => {
  const done = downloadAndChoose("moonshine-tiny");
  changeVoice({ model: "base" });
  asked[0].resolve();
  await done;
  assert.equal(voiceOf().model, "base");
});

test("a folder or a file from elsewhere is used, unless another model was chosen in the meantime", async () => {
  const adopt = async (answer, meanwhile) => {
    asked = [];
    const done = useExisting("/models/elsewhere");
    if (meanwhile) changeVoice({ model: meanwhile });
    asked[0].resolve(answer);
    await settled();
    asked[1]?.resolve();
    await done;
    return [asked.map(({ command }) => command), voiceOf().model, voiceOf().modelPath];
  };
  assert.deepEqual(await adopt({ model: "moonshine-base" }), [["adopt_model", "download_model"], "moonshine-base", ""]);
  assert.deepEqual(await adopt({ file: "/models/a.bin" }), [["adopt_model"], "file", "/models/a.bin"]);
  assert.deepEqual(await adopt({ model: "moonshine-base" }, "server"), [["adopt_model", "download_model"], "server", "/models/a.bin"]);
  assert.deepEqual(await adopt({ file: "/models/b.bin" }, "base"), [["adopt_model"], "base", "/models/b.bin"]);
});

test("a recording ends when the engine changes, because it would still go to the engine it started with", async () => {
  const heard = [];
  changeVoice({ engine: "deepgram" });
  dictate(speechEngine(voiceOf()), [], { onPhase: (phase) => heard.push(phase), onText: (text) => heard.push(text), onTrouble: (why) => heard.push(why) });
  asked[0].resolve();
  await settled();
  changeVoice({ language: "de" });
  assert.deepEqual(heard, ["opening", "listening"], "another setting leaves it alone");
  changeVoice({ engine: "local" });
  await settled();
  assert.deepEqual([heard, asked.map(({ command }) => command)], [["opening", "listening", null], ["start_dictation", "cancel_dictation"]]);
});

test("a failed download says why, a cancelled one says nothing, and neither changes the model", async () => {
  const failed = downloadAndChoose("moonshine-tiny");
  asked[0].reject({ message: "The disk is full" });
  await failed;
  assert.deepEqual(downloads.get(), { running: null, trouble: { id: "moonshine-tiny", reason: "The disk is full" } });

  asked = [];
  const cancelled = downloadAndChoose("moonshine-tiny");
  cancelDownload();
  await settled();
  assert.deepEqual(asked.map(({ command }) => command), ["download_model", "cancel_download"]);
  asked[0].reject({ message: "The download was cancelled" });
  await cancelled;
  assert.deepEqual([voiceOf().model, downloads.get()], ["", { running: null, trouble: null }]);
});

test("every model in the list has a download", () => assert.ok(MODELS.length > 0 && MODELS.every(({ bytes }) => bytes > 10e6)));
