# Timing a call in the real desktop app

These scripts run the built app on a private display, with a private audio server and a network that has only loopback. The caller is a recording. The answer is timed in the sound that the app plays, so the numbers include every buffer up to the speaker, and leave out a real microphone, a real speaker and Bluetooth.

By default the chat model is a stand-in, [model.mjs](model.mjs), which waits 400 ms and then writes 80 chunks each second. Those two numbers are assumptions about a hosted model. Detection, recognition, the daemon, the voice and playback all run in the app.

## Run it

Put the models where [boot](boot) and [setup.py](setup.py) look for them, under `~/.cache/orbit-call-lab`. If PipeWire is not installed, unpack its packages into `~/.cache/orbit-call-lab/pw`. Then build the daemon, the page and the shell, and make the recordings:

```sh
python3 said.py ../../../src-tauri/target/debug/orbit ~/.cache/orbit-call-lab/packs/x
VOICE_PACK=piper ./run turns moonshine-tiny turns.py 21
VOICE_PACK=piper ./run pauses moonshine-tiny pauses.py 3
VOICE_PACK=piper ./run whole moonshine-tiny whole.py
./compare parakeet-v3 kokoro 11 2
```

| Script | What it answers |
|---|---|
| [turns.py](turns.py) | How long from the last word to the first sound, and in which stage |
| [pauses.py](pauses.py) | Does the Bot talk over someone who pauses inside a sentence, and does it get the whole sentence |
| [whole.py](whole.py) | Do the words of a call stay out of the chat and every file, how soon does an interruption silence the voice, and does a typed message know the call |
| [crash.py](crash.py) | Does a call survive when the app and the daemon are killed |
| [compare](compare) | Before and after, in alternating blocks of the builds in `baseline` and `after` |

The recordings use the questions in [phrases.py](phrases.py). Each scenario checks its WAVs before starting the call. If the recorder fails to take a queued clip within ten seconds, check the named run directory.

`compare` prints the load before each block and saves a separate log under `$LAB/runs`. A failed block stops the comparison. To recompute a complete comparison from the latest runs, use `python3 summary.py parakeet-v3 2 11` for two blocks of eleven turns per build. The first turn of each block is reported separately.

## Offline calls

Use `OFFLINE_MODEL=fixture` to time the offline Ollama route with the same replies on both builds. This example makes the model wait ten seconds for the first text and then send four chunks per second. The timer starts at the caller's last word, after the readiness check.

```sh
OFFLINE_MODEL=fixture TTFT_MS=10000 TOKENS_PER_S=4 VOICE_PACK=kokoro ./run slow moonshine-tiny turns.py 5
```

For real inference, put `ollama` on the path and point `OLLAMA_MODELS` at a directory with the model already installed. The test runs its own server with only loopback networking. It reports end-to-end time only, since the model timestamps come from the stand-in.

```sh
OLLAMA_MODELS="$HOME/.ollama/models" OFFLINE_MODEL=qwen2.5:1.5b VOICE_PACK=kokoro ./run local parakeet-v3 turns.py 5
```

### Five-second target, December 29, 2026

Qwen2.5 1.5B through Ollama 0.40.26, Parakeet v3 and Kokoro on the same Intel Core Ultra 7 155U. Each row starts a new call with the same recordings. Times are seconds from the last voiced sample to the first audible reply, including the first question after connection. The Bot recalled Pepper in each run.

| Build | First turn | Pack | Name | Rain | Dry paws | Median |
|---|---:|---:|---:|---:|---:|---:|
| Earlier PR build (`04e5103e`) | 5.80 | 5.24 | 3.86 | 4.26 | 5.99 | 5.24 |
| Reuse instructions and speak the first phrase | 4.01 | 4.63 | 3.51 | 5.54 | 4.27 | 4.27 |
| Plus shorter timestamps, prototype | 3.99 | 3.34 | 3.03 | 4.15 | 3.78 | 3.78 |
| Final build | 4.51 | 4.22 | 3.27 | 2.66 | 3.28 | 3.28 |

The model processed 93 new prompt tokens on the first question, down from 205. Preparing the shared instructions moved some work into connection. Ollama's readiness request took 2.92 s on the final run and 1.90 s on the earlier build. Shortening repeated timestamps saved 28 tokens on each follow-up. Both date and time zone remain in the first message and reappear when either changes.

The timer stops when speech starts. The longest pause within an answer in the final run was 1.06 s, after “If it starts raining,” while Kokoro prepared the rest. The model chooses its words on each run, and CPU load varies. The earlier PR build also measured 8.28 s in the separate run below. Longer answers, busy CPUs and providers that wait for the entire response can exceed five seconds.

### Earlier offline results, December 29, 2026

Seconds from the caller's last voiced sample to the first sound at the virtual speaker on an Intel Core Ultra 7 155U. Each row includes the first turn after connection. The desktop shell was the same debug build throughout. The original daemon was built from `0e1d16c4`.

| Model and voice | First turn | Pack | Name | Rain | Dry paws | Median |
|---|---:|---:|---:|---:|---:|---:|
| Qwen2.5 1.5B and Kokoro | 8.78 | 5.18 | 3.89 | 8.28 | 9.99 | 8.28 |
| Slow fixture and Kokoro, original daemon | 13.26 | 16.71 | 15.51 | 17.16 | 17.34 | 16.71 |
| Slow fixture and Kokoro, streaming | 16.58 | 15.78 | 13.17 | 15.15 | 17.85 | 15.78 |
| Slow fixture and Piper, streaming | 13.56 | 13.49 | 12.05 | 13.43 | — | 13.46 |

Qwen ran through Ollama 0.40.26 with Parakeet v3 and recalled the dog's name. All five answers were single sentences. The slow fixture used Moonshine Tiny and two-sentence answers to exercise streaming. On the name question, Kokoro started speaking 1.10 seconds before the fixture finished sending text and Piper started 2.22 seconds early.

In the Piper run, Moonshine heard “drain her paws” instead of “dry her paws”. The fixture asked for a repeat at 11.99 seconds. The Piper median excludes that turn.

CPU load varied across runs, with other builds active during the streaming replay. The 15-second target depends on both generation and speech synthesis. A model that takes ten seconds to start leaves less than five seconds for recognition, the first sentence and playback.

## Results, December 28, 2026

An Intel Core Ultra 7 155U without a graphics card, 20 turns for each build after the first turn of each call, in two alternating blocks. The load was 6 to 9 on 14 threads. Seconds, median / p95. The [raw timings](results) include the first turns.

| | Moonshine Tiny and Piper, before | after | Parakeet v3 and Kokoro, before | after |
|---|---:|---:|---:|---:|
| **Last word to first sound** | 2.31 / 4.44 | **1.15 / 1.28** | 5.87 / 6.47 | **2.75 / 3.70** |
| Pause, recognition, dispatch | 1.23 / 2.83 | 0.26 / 0.28 | 3.28 / 3.77 | 0.29 / 0.51 |
| First text of the stand-in model | 0.40 / 0.40 | 0.40 / 0.40 | 0.40 / 0.40 | 0.40 / 0.40 |
| First text to first sound | 0.73 / 1.15 | 0.51 / 0.62 | 2.25 / 2.47 | 2.00 / 2.82 |

The fast setup was timed again after the voice for each Bot and the newest `main` were merged in: 1.12 / 1.25 over 15 turns.

The aim was a median under one second. The fast setup misses it by 0.15 s. The pause and recognition take 0.26 s, and the model is assumed to take 0.40 s. The rest is the first sentence being written, spoken by Piper and buffered. With Kokoro, making the first sentence takes most of the wait on this processor.

Not measured: a real chat model, a hosted voice, a realtime speech service, a real microphone and a real speaker.

In 15 sentences with a pause of 0.2 to 0.7 s inside, the Bot never talked over the caller and got the whole sentence. The original interruption run reported under 0.05 s, but the monitor trace was not retained to confirm playback at onset or sustained silence. Treat that figure as unverified. New runs require active audio at interruption and 300 ms of silence to confirm the stop.
