# Timing a call in the real desktop app

These scripts run the built app on a private display, with a private audio server and a network that has only loopback. The caller is a recording. The answer is timed in the sound that the app plays, so the numbers include every buffer up to the speaker, and leave out a real microphone, a real speaker and Bluetooth.

The chat model is a stand-in, [model.mjs](model.mjs), which waits 400 ms and then writes 80 tokens each second. Those two numbers are assumptions about a hosted model. Everything else is the real thing: detection, recognition, the daemon, the voice and playback.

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

`compare` prints the load of the computer before each block. Work on another project slows recognition and the voice a lot.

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

In 15 sentences with a pause of 0.2 to 0.7 s inside, the Bot never talked over the caller and got the whole sentence. An interruption silenced the voice in under 0.05 s.
