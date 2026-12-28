# Voice calls in Skydocked desktop

[Downloadable offline voices](offline/README.md) replaced the Kokoro download that this page describes. [How other assistants handle a spoken turn](conversation-research.md) explains the design.

Tested December 26, 2026 on Linux. All caller audio came from files. No physical microphone, loudspeaker, live account or paid service was used.

## How calls work

Start one hands-free call in an existing chat. The selected Bot still answers. Standard calls retain the Bot's model, history, tools and approvals. Offline calls require a downloaded recognizer, local Ollama and Kokoro. They disable tools. Calls ask for short responses. Skydocked speaks committed assistant text in sentences, so the wait still includes generation of a complete reply. Interrupting cuts playback, while the committed message stays in history.

Use Kokoro Heart for English. Start with Moonshine Tiny on a constrained CPU, or Skydocked's Parakeet v3 on a modern computer or workstation. Parakeet made fewer errors on this sample. Try the existing Bot before considering a smaller local model. Skydocked never switches it automatically. See [setup](../../README.md#call-a-bot) and [provider support](providers.md).

## Native desktop results

The Linux debug build ran inside Xvfb with only loopback networking, a private PipeWire output monitor and a file-backed recorder. The local model was Qwen3 4B Instruct 2507 through Ollama 0.40.25 on CPU. All three four-turn conversations recalled Pepper. Both recognizers made mistakes. Review the actual transcripts and listen to the replies. The clips omit the waits between replies.

| Recognizer and conditions | Time to first audio, median / p95 | Follow-ups only, median / p95 | Evidence |
|---|---:|---:|---|
| Moonshine Tiny | 6.11 / 6.84 s | 6.01 / 6.86 s | [Chat](evidence/moonshine.png) · [Audio](listen/desktop-moonshine.ogg) · [Timings](results/desktop-moonshine.jsonl) |
| Parakeet v3, separate run | 9.08 / 11.91 s | 8.93 / 9.19 s | [Chat](evidence/parakeet-idle.png) · [Audio](listen/desktop-parakeet-idle.ogg) · [Timings](results/desktop-parakeet-idle.jsonl) |
| Parakeet v3, concurrent tests | 10.33 / 18.59 s | 10.27 / 10.37 s | [Chat](evidence/parakeet.png) · [Audio](listen/desktop-parakeet.ogg) · [Timings](results/desktop-parakeet.jsonl) |

Each row covers four turns including the first after connection, with three follow-ups. Times start at the end of the injected recording and end at the first 10 ms output block above 500 PCM units. They exclude connecting, physical speaker delay and Bluetooth. The concurrent run peaked at 20.04 s. Small samples and different loads make these unsuitable as guarantees or a direct comparison of recognizer speed. An earlier Parakeet session ended during its fourth turn and is excluded.

In [ten interruptions](results/desktop-interrupt.jsonl), the last above-threshold output arrived 86 / 127 ms after the first input block. A local fixture returned the same long sentence on every turn. Skydocked ran actual recognition and synthesis. [Overlap](evidence/overlap.png) and [continued conversation](evidence/continued.png) show the same call. Speech onset pauses audio. Empty recognition resumes it. An in-flight Kokoro request can finish after a cut, delaying new synthesis, but Skydocked discards its output.

The [approval fixture](desktop/approve.mjs) asked for a write unrelated to the caller's question. The [card](evidence/decision.png) waited for a click. After [Deny](evidence/denied.png), the file was absent and the [fixture](results/desktop-approval.jsonl) received the tool result with the Bot and call instructions intact. Also checked [mute](evidence/muted.png), [device loss](evidence/lost.png) and [permission refusal](evidence/refused.png) with simulated input. The native recognizer currently launches a process per utterance. The desktop uses an adaptive energy detector and optional PipeWire WebRTC echo cancellation. The Silero tests below cover a prototype.

## Listening comparisons

The blind comparison uses the lab ONNX models. The desktop uses a separate int8 Kokoro v1.1 build through sherpa-onnx. It logged an unknown phoneme (U+025A) during synthesis. Check pronunciation in the desktop clips too. Naturalness remains a listening decision.

[Blind A](listen/A.ogg) · [Blind B](listen/B.ogg) · [Blind C](listen/C.ogg) · [Answer key](listen/key.txt)

The recordings use the same five lines and match RMS level per line. Listen for the reaction to missing a train, the time of day, “Maya” and “API”. Pick the voice you would want for a long conversation, or reject all three. Machine transcription is a check on words, not a rating of naturalness.

[Short replies](listen/call-brief.ogg) · [Ordinary replies](listen/call-rtx.ogg) · [Two-thread chat](listen/call-compact.ogg) · [Four-thread chat](listen/call.ogg) · [Full daemon baseline](listen/daemon.ogg)

## Baseline before implementation at 1a139a7c

A fast voice model does not guarantee a fast call. In the isolated [real daemon run](results/daemon.jsonl), the first reply took 26.45 seconds to prepare. Recognition took 0.11 s, the bot took 15.77 s, and synthesizing its entire seven-item answer took 10.56 s. The [server](evidence/daemon-timing.txt) spent 12.21 s processing 6,224 input tokens. The local 4B model ignored a one-sentence persona instruction. Prompting for brevity alone is unreliable.

The next three waits were 1.46, 13.05 and 8.96 s. Median and p95 across these four were 11.00 and 24.44 s. These sums reconstruct sequential work measured separately. They exclude detecting the end of speech, hardware buffers and any app startup. The four questions used one Skydocked session, Skydocked's Parakeet download, a real local Qwen3 4B Instruct 2507 server, and Kokoro. The bot recalled Pepper. The three-minute replay intentionally retains the waits. This is the baseline to improve, not a live desktop recording.

A separate isolated test verified persona forwarding and a denied file write with a fake provider. The mock xAI endpoint received the expected answer and returned the expected bytes. This does not prove a real provider's fidelity or that a small model will choose tools correctly. [42 existing tests and two bridge tests passed](evidence/orbit-tests.txt). The local daemon and prompt-capture tests also passed under Node 24.

## Prepare the model while the caller speaks

In [six matched pairs](results/prefix-pairs.jsonl), each run used a fresh local model server and the same recorded Skydocked request with 27 tool definitions. Temperature was zero. The replies were identical within every pair. With no preparation, first speech took 2.77 / 2.78 s after text arrived. Preparing the stable prompt first took 1.54 / 1.55 s, then speech took 1.27 / 1.27 s. Counting the preparation, it took 2.81 / 2.82 s. The gain comes only when preparation overlaps work like listening. [Prompt evaluation](evidence/prefix-timing.txt) fell from 6,224 tokens to 20 after the preparation request.

This replay held the timestamp fixed. It excludes server startup, recognition, endpointing and device delay. The model gave a single sentence, unlike the longer daemon response. Initial prompt processing also varied considerably between runs. Do not interpret the 1.27 s result as the 26.45 s baseline fixed. A production trial must measure the full path with changing context and stop playback immediately on interruption.

## What a shorter prompt can hide

The following runs use a short lab instruction and no tool definitions. They isolate model throughput. Do not treat them as expected Skydocked call times. All numbers below are measured on one Ryzen 9 5900X with 12 physical cores, 24 threads, 62 GiB of visible RAM and an RTX 3070 with 8 GiB of VRAM. No result describes a real decade-old machine or a 5090.

| Local profile | Load s | Cold first speech s | Warm speech s | Last 10 turns s |
|---|---:|---:|---:|---:|
| 2 CPU cores, Moonshine Tiny, Qwen3 0.6B | 1.48 / 1.65 | 4.78 / 5.28 | 2.83 / 3.60 | 3.03 / 3.56 |
| 4 CPU cores, Parakeet, Qwen3 1.7B | 2.77 / 2.99 | 6.42 / 6.76 | 2.88 / 5.87 | 2.92 / 5.07 |
| 4 CPU cores, Parakeet, Qwen3 4B on RTX 3070 | 3.59 / 3.74 | 5.88 / 6.13 | 2.06 / 2.88 | 2.36 / 2.88 |

Each pair is median / p95. [Raw runs](results/resident.jsonl) include ten fresh processes per profile with cached files and one continuous 20-turn history per profile. The CPU limits simulate constrained hardware. They cannot reproduce older CPU instructions, memory bandwidth or thermals. The two Parakeet profiles used the older cached conversion. All three use Kokoro Heart on CPU. The 4B model used Vulkan. Only loopback was available. The accuracy test ran on separate cores during part of the cold series. The standalone daemon trial overlapped some sustained CPU work. Repeat on idle target machines before setting performance guarantees.

Cold first speech adds model startup to a first question with no overlap. Warm measures turns 2 through 20. Onset starts at the final above-threshold caller sample and includes the simulated endpoint delay, recognition, generation until a phrase is available, its synthesis and leading silence to the first sample over 0.015 amplitude. It excludes physical output latency. Processing uses prerecorded blocks without real-time pacing. The queue simulation saw no extra gaps between phrases. Each profile mentioned Pepper on five of five recall prompts. The smallest model often said “my dog” instead of “your dog”. Repeating four questions is a stress check, not evidence of broad reasoning quality.

| Peak resident memory in MiB | Cold speech worker | Cold model server | Sustained worker / server maxima |
|---|---:|---:|---:|
| 2 CPU cores | 624 / 633 | 868 / 869 | 759 / 878 |
| 4 CPU cores | 1,370 / 1,384 | 1,547 / 1,549 | 1,503 / 1,550 |
| RTX 3070 | 1,426 / 1,445 | 3,209 / 3,209 | 1,710 / 3,208 |

Cold columns show median / p95 of each process high-water mark. These peaks may occur at different times and include mapped files. Do not sum them as simultaneous RAM usage. The 2,048-token [GPU run](evidence/gpu.txt) reported 2,721 MiB of Vulkan allocations including the model, context and compute buffers. The daemon experiment used 16,384 tokens of capacity.

## Recognition and speech

| Recognition | Clean word error | With 10 dB noise | Clean decode s | Noisy decode s |
|---|---:|---:|---:|---:|
| Skydocked Parakeet v3 int8 | 0.51% | 1.02% | 0.61 / 0.89 | 0.60 / 0.86 |
| Cached Parakeet v3 int8 | 2.03% | 2.23% | 0.89 / 1.80 | 1.23 / 2.30 |
| Moonshine Tiny English | 3.05% | 5.69% | 0.49 / 0.78 | 0.53 / 0.89 |
| Whisper Tiny int8 | 5.58% | 9.85% | 0.87 / 1.42 | 1.02 / 1.30 |

Four LibriSpeech clips from one reader, 197 distinct reference word positions, five repeats per condition. Error rate counts substitutions, insertions and deletions divided by reference words. Noise is seeded Gaussian noise. The [summary](evidence/summary.txt) includes per-clip median and p95 error. The Skydocked conversion ran with a different affinity limit. Compare accuracy directly, but treat speed differences as provisional.

| Synthesizer | Warm render s | Median render / playback | Trials |
|---|---:|---:|---:|
| Kokoro 82M ONNX | 0.78 / 1.11 | 0.19 | 20 |
| Piper LibriTTS-R Medium | 0.08 / 0.12 | 0.029 | 20 |
| Qwen3-TTS 0.6B CustomVoice | 9.88 / 14.44 | 1.41 | 5 |

These are whole sample render times. The Qwen PyTorch implementation was slower than playback even on GPU. Its peak allocated CUDA memory reached 2,394 MiB. Its p95 is especially uncertain. A streaming implementation deserves a separate 5090 test. The [model sources and license notes](sources.md) explain the shortlist.

## Timing and interruptions

- In an [alternating 40-turn test](results/paired.jsonl) on the same GPU, ordinary replies reached speech in 1.96 / 2.19 s. Requesting a short first sentence and no emojis reached 1.36 / 1.42 s. The prompt changes the response. The desktop requests short replies by default.
- In 20 synthetic trials, a 256 ms silence threshold split every 450 ms hesitation. A 576 ms threshold split none. Silence and white noise alone each triggered zero of 20. This is an initial threshold, not a universal pause rule.
- With a fixed 60 ms echo path plus a reflection, WebRTC cancellation reduced false interruptions from 20 of 20 to zero. Detection during overlapping speech took 143 / 181 ms in the audio timeline. This does not measure when a real speaker stops. The in-memory queue discarded late audio. A deterministic cancellation sequence passed 1,000 replays.
- Still unverified on physical headsets, changing echo paths, a real older CPU, a 5090 and paid provider accounts. The fastest lab figures use a smaller prompt and resident models. Use the desktop table for observed app latency.

[Architecture experiments](design.md) · [Hosted providers, pricing and privacy](providers.md) · [Reproduction guide](reproduce.md)
