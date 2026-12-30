# Replaying the voice lab

All commands below run in this directory on Linux. The lab scripts use files and arrays. The desktop harness uses a private virtual output and a file-backed recorder. Reruns replace generated measurements, so use a copy to keep the original evidence. No provider accounts are required. Tests depend on Linux network namespaces, FFmpeg, the WebRTC audio processing development package, and Node 24.x and npm as required by Skydocked. A CUDA GPU is required for the Qwen voice and a Vulkan GPU for the 4B chat run. The other profiles run on CPU. On CPU hosts use the [CPU replay](#cpu-replay) below.

For Stop-to-editable-draft latency, see the [desktop dictation replay](desktop/dictation.md).

## Inspect the saved data

With Python 3.12, NumPy and SoundFile installed, run `python verify.py`. This checks the retained JSONL and mono Opus listening files and computes the percentiles. No model downloads, GPU or Skydocked install are needed for this step. The summary uses linear interpolation at the 50th and 95th percentiles.

## Prepare a fresh run

```sh
export LAB="$HOME/.cache/orbit-call-lab"
export ORBIT_LAB="$LAB"
mkdir -p "$LAB/models" "$LAB/orbit"
uv venv --python 3.12 "$LAB/env"
uv pip sync --python "$LAB/env/bin/python" requirements.lock
export PY="$LAB/env/bin/python"
cp evidence/question*.wav "$LAB/"
c++ -std=c++17 echo.cc -o "$LAB/echo" $(pkg-config --cflags --libs webrtc-audio-processing-1)
```

The model files are outside Git. [File checksums](evidence/files.sha256) are relative to `~/.cache`. Use the exact paths there. For the extra Skydocked build, verify each hash against [Skydocked's download catalog](../../app/src/core/voice/downloads.json). A cached revision and Skydocked's revision share a model name but give different results.

- Put the catalog's `moonshine-tiny` files in `$LAB/models/moon` and `parakeet-v3` files in `$LAB/models/orbit-parakeet`. Each file URL is `{host}/{repo}/resolve/{commit}/{filename}`. The older [Parakeet snapshot](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tree/2bda32ec70b097a55adaa07d9a7173915b43cc78) and [Whisper snapshot](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny/tree/65176e2deb88badc814a94058666cadccc29b61c) use the Hugging Face cache paths in the checksum file.
- Under `$LAB/models` put [Kokoro's ONNX model and voices](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.1), [Silero VAD](https://github.com/snakers4/silero-vad/tree/master/src/silero_vad/data) as `vad.onnx`, [Piper LibriTTS-R Medium](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/libritts_r/medium) as `v.onnx` plus `v.onnx.json`, and the complete [Qwen CustomVoice directory](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) as `qwen3-tts-0.6b`. Use a separate Python 3.12 environment for [Qwen dependencies](evidence/qwen-versions.txt), with a compatible CUDA build of PyTorch. Set `QPY` to its Python executable.
- In `~/.cache/voice-cleanup-lab/llm` put the Unsloth Q4_K_M files for [0.6B](https://huggingface.co/unsloth/Qwen3-0.6B-GGUF), [1.7B](https://huggingface.co/unsloth/Qwen3-1.7B-GGUF) and [4B Instruct 2507](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF), renamed as in the checksum file. Build [llama.cpp at 1d113fe](https://github.com/ggml-org/llama.cpp/tree/1d113fe07aaf9ab8cd2348b386df10c6df711374) with Vulkan into `~/.cache/voice-cleanup-lab/src/llama-build`. Set `ORBIT_GPU` to the correct llama.cpp device ID on your machine. This machine used Vulkan1. Check the log for layer offload.
- For [LibriSpeech test-clean](https://www.openslr.org/12), copy the four original FLACs named in the checksum file into `~/.cache/voice-lab/dl-libri`, keeping the FLAC bytes but using the listed .wav filenames. Extract each matching reference from the chapter transcript without its ID or trailing newline. SoundFile detects the format from the header. The four generated Pepper questions are separate from this accuracy set.

## CPU replay

For this subset, prepare the lab environment and question WAVs above, Moonshine, the older Parakeet snapshot, Kokoro, Piper, Silero VAD and the 0.6B and 1.7B chat models. Build the same llama.cpp revision with Vulkan disabled. Skip the Qwen voice, 4B model, CUDA environment and GPU device setup.

```sh
export OPENBLAS_NUM_THREADS=1
"$PY" voices.py --cpu-only kokoro
"$PY" voices.py --cpu-only piper
"$PY" listen.py --cpu-only
unshare -Urn sh -ec 'ip link set lo up; "$PY" resident.py --cpu-only'
"$PY" verify.py --cpu-only
```

The CPU replay writes only its own measurements and reels under `$ORBIT_LAB/cpu-replay`. The verifier checks 21 rows per voice, ten audit rows, two WAV reels and 22 resident rows for the compact and medium profiles. It does not read the archived GPU runs, desktop recordings or other experiments. Use the same lab directory throughout. Each new replay replaces the previous CPU subset.

## Reproduce the tests

```sh
for model in kokoro piper; do "$PY" voices.py "$model" 4; done
HF_HUB_OFFLINE=1 "$QPY" voices.py qwen3-tts-0.6b 1
for model in moon tiny parakeet; do "$PY" recognize.py "$model"; done
taskset -c 6-9 "$PY" recognize.py orbit-parakeet
"$PY" listen.py
"$PY" interrupt.py
"$PY" echo.py
for mode in small small-tuned small-plus compact-live moon-live medium medium-live rtx-live; do
  "$PY" turns.py "$mode" 20
done
for profile in compact medium rtx brief paired; do "$PY" conversation.py "$profile"; done
export OPENBLAS_NUM_THREADS=1
unshare -Urn sh -ec 'ip link set lo up; "$PY" resident.py'
```

CPU numbers 6 through 9 refer to this host. Pick four allowed physical cores on another machine. The last command runs ten fresh processes and one 20-turn session per profile. The first ten processes have a warm OS file cache. Only the loopback network is present. No model download belongs inside that namespace. The TTS comparison uses four cycles for CPU voices and one for the GPU voice. The old exploratory `gpu-live` run is excluded. Only the later `rtx-live` run had confirmed GPU placement.

## Skydocked control experiments

Export into an empty directory for the following steps. The test files use real daemon code and temporary workspaces. The bridge test uses a fake model and a local imitation of the xAI endpoint. The local test uses the actual OpenAI-compatible adapter and a local Qwen model. Neither tests the desktop window.

```sh
git -C ../.. archive 1a139a7c | tar -x -C "$LAB/orbit"
cp bridge.test.ts.txt "$LAB/orbit/test/bridge.test.ts"
cp results/turns-medium-live.jsonl "$LAB/orbit/test/dialogue.jsonl"
cp results/kokoro-0.wav "$LAB/orbit/test/fixture.wav"
(cd "$LAB/orbit" && npm ci && npm test -- test/live-call.test.ts test/speech.test.ts test/voice.test.ts test/bridge.test.ts)
unshare -Urn sh -ec 'ip link set lo up; taskset -c 6-9 "$PY" daemon.py'
```

The daemon recording reconstructs timing from separate recognition, daemon and synthesis steps. It waits for a committed reply. It excludes endpoint detection and hardware latency. The other call reels use simulated endpoints and sentence scheduling without Skydocked. Compare these paths separately.

## Test prompt preparation without changing the bot's tools

After the Skydocked export step run the following. The temporary test captures only the synthetic test session's request on loopback. It retains the system instructions, persona and tool schemas. The model server cannot execute tool calls in this test. Inspect the server logs for how much of the prefix was reused.

```sh
unshare -Urn sh -ec 'ip link set lo up; taskset -c 6-9 "$PY" prefix.py'
"$PY" verify.py
```

The repeated replay keeps the timestamp stable and alternates trial order in blocks of four. Six fresh servers receive the question directly. Six receive a one-token preparation request with “Ready.” before the same question. The earlier five-row exploratory run in results/prefix.jsonl included three unrelated single prompts. It is excluded from the reported percentiles. This is an optimistic bound on caching, since a real app may change system text or tool availability between turns. Do not submit a dummy message to an actual bot.


## Desktop replay on Linux

Use the repository root for this section. The native replay requires the Skydocked build prerequisites, Node 24, Python 3, FFmpeg, ImageMagick, xdotool, Xvfb, dbus-run-session, PipeWire, WirePlumber, PulseAudio utilities and a working unprivileged network namespace. Use a clean test environment without account credentials. The harness sets a temporary home, uses a dedicated X server, disables hardware discovery on its private audio server and checks that the only input is the virtual output monitor. The app sees a file-backed parec on its restricted PATH. Do not run desktop/start directly.

1. Prepare the four WAV inputs, Moonshine and Skydocked Parakeet as above. Install the matching recognizer runtime and Kokoro through Skydocked's Voice settings in a test profile. No microphone test is needed. Copy its data folders `voice-models/sherpa-onnx` and `kokoro-heart` to `$LAB/desk/sherpa-onnx` and `$LAB/desk/kokoro-heart`. The Linux data root is `$XDG_DATA_HOME/io.github.l0cky12.Orbit`, normally under `~/.local/share`.
2. For offline calls install Ollama (tested with 0.40.25) and prepare `~/.cache/voice-cleanup-lab/llm/qwen3-4b.gguf` as above. The script imports it into each new temporary home. Allow about 3 GB per run. Set OLLAMA_BIN to the absolute executable if needed.
3. Run these commands. Each run prints its own directory. The fixed clicks assume the default Linux UI scale and an English desktop at the harness resolution. Inspect the screenshots if a timeout occurs.

```sh
npm ci
npm --prefix app ci
npm run build
npm --prefix app run build
cargo build --manifest-path src-tauri/Cargo.toml --locked
bash prototypes/orbit-voice/desktop/boot moonshine-tiny
bash prototypes/orbit-voice/desktop/boot parakeet-v3
run=$(cat "$LAB/desk/latest")
python prototypes/orbit-voice/desktop/reel.py "$run" "$run/call.jsonl" "$run/replies.ogg"
bash prototypes/orbit-voice/desktop/boot interrupt
bash prototypes/orbit-voice/desktop/boot approval
```

For offline calls, inspect call.jsonl and check0.png through check3.png. The first two questions establish and recall the name Pepper. Playback timestamps use the private sink's 24 kHz s16le stream, with two seconds of quiet separating turns. The interruption and approval modes use a local imitation of a chat provider with real transcription, the daemon, the desktop interface and Kokoro. Inspect cuts.jsonl, overlap.png and continued.png for the interruption run. Check decision.png, denied.png and approval.log for the denial. The harness checks for the tool response and verifies that walk.txt is absent. The desktop samples strip inter-turn gaps. Re-encode generated lab WAVs with `ffmpeg -i input.wav -c:a libopus -b:a 48k output.ogg` to replace a checked-in comparison.

The Moonshine run used an already running local test daemon. The separate Parakeet run started a new daemon. Warm follow-ups exclude turn one. No offline desktop timing includes initial model import or call setup. See the resident profile tests for process cold starts.
