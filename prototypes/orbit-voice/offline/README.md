# Offline voices in Skydocked desktop

Measured on December 27, 2026 on one Linux computer: AMD Ryzen 5 3600 with 10 of 12 threads online, 31 GiB of memory, no graphics card used. The caller's questions came from recordings and the replies went to a virtual sound output. Nobody has judged how natural the voices sound. That needs your ears.

## Listen

| What | Clips |
|---|---|
| The same eight lines in all twelve voices, without their names | [A](audio/A.ogg) · [B](audio/B.ogg) · [C](audio/C.ogg) · [D](audio/D.ogg) · [E](audio/E.ogg) · [F](audio/F.ogg) · [G](audio/G.ogg) · [H](audio/H.ogg) · [I](audio/I.ogg) · [J](audio/J.ogg) · [K](audio/K.ogg) · [L](audio/L.ogg) |
| Kokoro with the pauses of the runtime, then with the pauses of Skydocked | [Before](audio/pauses-before.ogg) · [After](audio/pauses-after.ogg) |
| Four replies of an offline call after a restart, with the waits cut out | [Call](audio/offline-call.ogg) |

<details><summary>Which clip is which</summary>

A Kokoro Michael, B KittenTTS Kiki, C KittenTTS Luna, D Kokoro Bella, E KittenTTS Jasper, F Kokoro Heart, G KittenTTS Bruno, H Kokoro George, I KittenTTS Rosie, J Piper Kristin, K Kokoro Emma, L KittenTTS Hugo.
</details>

## Which voice for which computer

Each row is the median of 15 passages, in three passes with the order changed. A time below 1.0 keeps up with playback. [Raw rows](results/speed.csv).

| Voice | Seconds of work for one second of speech, on 1 / 2 / 4 / 6 threads | Wait for a sentence of 13 words, 2 threads | Peak memory |
|---|---:|---:|---:|
| Piper | 0.09 / 0.05 / 0.04 / 0.05 | 0.2 s | 202 MiB |
| KittenTTS | 0.46 / 0.39 / 0.37 / 0.39 | 2.8 s | 187 MiB |
| Kokoro, full precision | 0.89 / 0.51 / 0.35 / 0.32 | 1.7 s | 506 MiB |
| Kokoro, 8-bit, not offered | 1.84 / 1.49 / 1.37 / 1.38 | 4.9 s | 290 MiB |

- **Kokoro for four cores and 8 GB of memory or more.** The 8-bit model is a smaller download, but it falls behind its own playback here. This processor has no VNNI instructions, which speed up 8-bit models, so a newer one can give another result. Skydocked gives Kokoro up to four threads.
- **Piper below that.** One thread of this processor needs 0.09 seconds for a second of speech, so a computer that is ten times slower should still keep up.
- **KittenTTS when the download has to be small.** It is 41 MB against 360 MB. The row above is Bella, its slowest speaker, which Skydocked does not offer. Bella and Leo speak at 123 and 133 words per minute. The other six speak at 162 to 201. Several of them say “St. Louis” as “scent Louis”.

## Pauses

The runtime keeps a fifth of each pause unless it is told otherwise. Kokoro then left about 0.14 s between two sentences. Kokoro itself plans 0.7 to 0.9 s. Skydocked keeps 60% of a pause for Kokoro and 40% for KittenTTS, which leaves about half a second. Half a second is a choice from the way people talk, not from a listening test.

## Calls with the network off

Each run had only the loopback interface. The wait runs from the end of the question to the first sound of the reply.

| Recognizer and chat model | Turns | Median | Range |
|---|---:|---:|---:|
| Moonshine Tiny and Qwen2.5 1.5B | [20](results/call-20.jsonl) | 4.5 s | 2.6 to 8.9 s |
| Parakeet v3 and Qwen3 4B | [8](results/call-4b.jsonl) | 8.2 s | 7.2 to 11.6 s |

All turns got a spoken reply. The chat model took a median of 1.8 s of the 4.5 s. Skydocked speaks when the reply is complete, so a long answer waits longer. Moonshine Tiny heard “cat” as “catch”, and the 1.5B model answered some questions badly. Parakeet heard “Pebble” as “Peb”. The 4B model gave better answers, with one stray Chinese character. The 20-turn run came before the fixes from the review, which do not change a call in a new chat.

In [ten interruptions](results/interruptions.jsonl), the voice stopped a median of 86 ms after the caller began to speak, and 109 ms at most.

## The whole path in the app

A new profile had no voice. The call button opened the list, Kokoro downloaded, and **Preview** played. Skydocked then restarted with the network off, kept the voice, completed a call and read a reply aloud.

| Before | After |
|---|---|
| ![Play ends in a message to install a system voice](evidence/before-missing.png) | ![The call button opens three voices, and Kokoro is recommended](evidence/library.png) |

[Download](evidence/progress.png) · [Preview](evidence/previewed.png) · [During a call](evidence/in-call.png) · [After the call](evidence/offline-call.png) · [Read aloud](evidence/read-aloud.png) · [Settings before](evidence/before-library.png)

## Not tested

- A computer that is ten years old, a Ryzen 9, or any graphics card. No voice uses the graphics card. [An earlier test](../README.md#recognition-and-speech) ran Qwen3-TTS 0.6B on an RTX 3070, and it took 1.41 seconds for a second of speech.
- ARM64. The files are pinned, but no ARM64 computer ran them.
- Real speakers, microphones, headphones and echo.
- Any language but English.

## Run it again

`render.py` makes the clips with the voice process of Skydocked. The second path is a folder with the installed voices, such as `~/.local/share/io.github.l0cky12.Orbit`.

```bash
python3 render.py path/to/orbit path/to/voices output-folder
```

`speed.c` makes the speed table. Build it against the `c-api.h` and the libraries of sherpa-onnx 1.13.8.
