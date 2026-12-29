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
