import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
const { ACCURACIES, MODELS, modelOf } = await load("/src/core/voice/catalog.ts");
const { fit, guessPreset, PRESETS, recommend } = await load("/src/core/voice/recommend.ts");
const { modelCommand, programCommand, SERVERS } = await load("/src/core/voice/setup.ts");
const { firstVoice, localEngine } = await load("/src/core/voice/config.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");

const shell = JSON.parse(readFileSync(new URL("./voice-shell.json", import.meta.url), "utf8"));
const reopened = (prefs) => parseView(JSON.parse(JSON.stringify({ ...firstView, prefs }))).prefs;
const best = (hardware, locale = "en-US") => recommend(hardware, locale).map(({ model }) => model.id);
const values = (key) => new Set(MODELS.flatMap((model) => model[key]));

const FOLDER = "/home/o'neil/my models";
const commandsOf = (model, hardware, folder = FOLDER) =>
  model.run.runtime === "server"
    ? SERVERS[model.run.server].commands(model.run, model, hardware, folder).map(([, command]) => command)
    : [programCommand(model.run.runtime, hardware, folder).command, modelCommand(model.run, model.downloadMb, folder).command];

test("voice settings survive a restart, and settings from before they existed still load", () => {
  const voice = {
    engine: "local", model: "canary-180m", modelPath: "/models/mine.bin", whisperPath: "/opt/whisper-cli", sherpaPath: "/opt/sherpa",
    serverUrl: "http://127.0.0.1:9/inference", serverModel: "large", language: "fr",
  };
  assert.deepEqual(reopened({ ...firstView.prefs, voice }).voice, voice);
  assert.equal("voice" in reopened(firstView.prefs), false);
  assert.deepEqual(reopened({ ...firstView.prefs, voice: { ...voice, model: "left-the-catalog" } }).voice, { ...voice, model: "base" });
});

test("the shell gets each kind of engine in the form that its own tests read", () => {
  const typed = { ...firstVoice, language: "de", modelPath: " /models/mine.bin ", serverUrl: " http://127.0.0.1:9000/v1/audio/transcriptions ", serverModel: " mine " };
  for (const [model, engine] of Object.entries(shell.engines)) {
    assert.deepEqual(localEngine({ ...typed, model, whisperPath: engine.program ?? "" }), engine, model);
  }
});

const checksumsOf = ({ sha256, files = {} }) => (sha256 ? [sha256] : Object.values(files));

test("the catalog reaches from a phone to a server, and every entry is complete", () => {
  assert.equal(new Set(MODELS.map(({ id }) => id)).size, MODELS.length);
  assert.deepEqual(values("platforms"), new Set(["linux", "macos", "windows", "ios"]));
  assert.deepEqual(values("backends"), new Set(["cpu", "cuda", "rocm", "vulkan", "metal", "coreml", "mlx", "onnx"]));
  assert.deepEqual(values("accuracy"), new Set(ACCURACIES));
  for (const { id, run, downloadMb, memoryGb, vramGb, cpu, gpu } of MODELS) {
    for (const sha256 of checksumsOf(run)) assert.match(sha256, /^[0-9a-f]{64}$/, id);
    assert.ok(downloadMb > 0 && memoryGb > 0, id);
    assert.ok(cpu || gpu, `${id} runs somewhere`);
    assert.equal(vramGb !== null, gpu !== null, `${id} names its GPU memory`);
  }
});

test("each kind of computer gets the models that suit it", () => {
  assert.deepEqual(best(PRESETS.phone.hardware), ["moonshine-base", "moonshine-tiny"]);
  assert.deepEqual(best(PRESETS.laptop.hardware), ["parakeet-v3", "moonshine-tiny"]);
  assert.deepEqual(best(PRESETS.mac.hardware), ["parakeet-mlx", "moonshine-tiny"]);
  assert.deepEqual(best(PRESETS.desktop.hardware), ["qwen3-asr", "moonshine-tiny", "nemotron-30b"]);
  assert.deepEqual(best(PRESETS.server.hardware), ["qwen3-asr", "moonshine-tiny", "nemotron-30b"]);
  assert.deepEqual(best(shell.hardware), best(PRESETS.server.hardware));
  assert.deepEqual(best(PRESETS.laptop.hardware, "fr-FR"), ["parakeet-v3", "tiny"]);
});

test("a model that does not fit says why, and two cards can share the largest one", () => {
  const { laptop, desktop, phone } = PRESETS;
  assert.match(fit(modelOf("voxtral-small"), laptop.hardware).reason, /GPU/);
  assert.match(fit(modelOf("large"), phone.hardware).reason, /^Runs on Linux/);
  assert.ok("reason" in fit(modelOf("voxtral-small"), desktop.hardware));
  assert.equal(fit(modelOf("voxtral-small"), shell.hardware).on, "GPU");
  assert.ok("reason" in fit(modelOf("voxtral-small"), { ...shell.hardware, gpus: shell.hardware.gpus.slice(1, 2) }));
});

test("a computer whose memory and graphics are unknown still gets a recommendation", () => {
  const unknown = { os: "linux", arch: "x86_64", cpu: "", cores: 0, memory: 0, gpus: [{ name: "Some card", vendor: "intel", memory: null, compute: null }], acceleration: "cpu" };
  assert.notEqual(best(unknown).length, 0);
});

test("a browser starts with the example that looks like its computer", () => {
  assert.equal(guessPreset("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "Apple GPU"), "phone");
  assert.equal(guessPreset("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "ANGLE (Apple, Apple M3)"), "mac");
  assert.equal(guessPreset("Mozilla/5.0 (X11; Linux x86_64)", ""), "laptop");
});

test("no setup command asks for an administrator, skips a checksum or opens a server to the network", () => {
  for (const { hardware } of Object.values(PRESETS)) {
    for (const model of MODELS) {
      const commands = commandsOf(model, hardware).filter(Boolean);
      const script = commands.join("\n");
      assert.doesNotMatch(script, /sudo|0\.0\.0\.0|undefined/, model.id);
      if (model.run.runtime === "server") assert.match(script, /--host 127\.0\.0\.1/, model.id);
      else {
        assert.match(commands.at(-1), /\/resolve\/[0-9a-f]{40}\//, `${model.id} comes from a commit, which never changes`);
        for (const sha256 of checksumsOf(model.run)) assert.match(commands.at(-1), new RegExp(`${sha256} [^&]*sha256sum -c`), model.id);
      }
      for (const command of commands) execFileSync("sh", ["-n", "-c", command]);
    }
  }
});

const card = (gb, compute = 12) => ({ name: `${gb} GB card`, vendor: "nvidia", memory: gb * 1024, compute });
const withCards = (...sizes) => ({ ...shell.hardware, gpus: sizes.map((gb) => card(gb)) });

test("a model is split in equal parts, and only over cards that can each hold one", () => {
  const voxtral = modelOf("voxtral-small");
  const serve = (hardware) => commandsOf(voxtral, hardware).at(-1);
  assert.match(serve(withCards(32, 32)), /CUDA_VISIBLE_DEVICES=0,1 vllm serve .*--tensor-parallel-size 2/);
  assert.match(serve(withCards(8, 32, 32)), /CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=1,2 .*--tensor-parallel-size 2/);
  assert.match(serve(withCards(8, 141)), /CUDA_VISIBLE_DEVICES=1 /);
  assert.doesNotMatch(serve(withCards(141)), /tensor-parallel/);
  assert.match(fit(voxtral, withCards(48, 8)).reason, /equal parts on 2/);
});

test("a card that is too old for vLLM gets another model", () => {
  const old = { ...shell.hardware, gpus: [card(11, 6.1)] };
  assert.deepEqual(best(old), ["parakeet-v3", "moonshine-tiny"]);
  assert.match(fit(modelOf("qwen3-asr"), old).reason, /RTX 20 series or newer/);
  assert.equal(fit(modelOf("large"), old).on, "GPU");
  assert.equal(fit(modelOf("qwen3-asr"), { ...old, gpus: [card(11, 7.5)] }).on, "GPU");
  assert.match(commandsOf(modelOf("qwen3-asr"), { ...old, gpus: [...old.gpus, card(8)] }).at(-1), /CUDA_VISIBLE_DEVICES=1 /);
});

test("only the cards that the acceleration can use count", () => {
  const radeon = { name: "AMD GPU", vendor: "amd", memory: 96 * 1024, compute: null };
  const { gpus } = withCards(8);
  assert.ok("reason" in fit(modelOf("voxtral-small"), { ...shell.hardware, gpus: [radeon, ...gpus] }));
  assert.equal(fit(modelOf("large"), { ...shell.hardware, acceleration: "vulkan", gpus: [...gpus, radeon] }).on, "GPU");
});

test("vLLM never reports how it is used", () => {
  const served = MODELS.filter(({ run }) => run.server === "vllm");
  assert.notEqual(served.length, 0);
  for (const model of served) assert.match(commandsOf(model, shell.hardware).at(-1), /VLLM_NO_USAGE_STATS=1/, model.id);
});

test("a download repairs a model folder that lost its files, and keeps what was in it", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "orbit voice "));
  t.after(() => rmSync(folder, { recursive: true }));
  const { run, downloadMb } = modelOf("moonshine-tiny");
  const [programs, models] = ["programs", "models"].map((name) => join(folder, name));
  for (const each of [programs, join(models, run.folder)]) mkdirSync(each, { recursive: true });
  writeFileSync(join(models, run.folder, "mine.txt"), "");
  writeFileSync(join(programs, "curl"), `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\necho a file > "$2"\n`, { mode: 0o755 });
  writeFileSync(join(programs, "sha256sum"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  execFileSync("sh", ["-c", modelCommand(run, downloadMb, models).command], { env: { ...process.env, PATH: `${programs}:${process.env.PATH}` }, stdio: "pipe" });
  assert.deepEqual(readdirSync(join(models, run.folder)).toSorted(), Object.keys(run.files).toSorted());
  assert.deepEqual(readdirSync(join(models, `${run.folder}.~1~`)), ["mine.txt"]);
});

test("whisper.cpp is built for the card that was found", () => {
  const build = (acceleration) => programCommand("whisper", { ...shell.hardware, acceleration }, FOLDER).command;
  assert.match(build("cuda"), /GGML_CUDA=1/);
  assert.match(build("rocm"), /GGML_VULKAN=1/);
  assert.doesNotMatch(build("cpu"), /GGML_/);
});

test("a system without a ready sherpa-onnx program is sent to its page", () => {
  const { command, page } = programCommand("sherpa", PRESETS.mac.hardware, FOLDER);
  assert.equal(command, null);
  assert.match(page, /^https:/);
});
