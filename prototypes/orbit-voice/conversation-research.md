# How Skydocked handles a spoken turn

Reviewed December 27, 2026. Product interfaces and public APIs can use different models. The API documentation below does not establish the internal design of a consumer app.

## Conversation design

Skydocked uses a local recognizer, the current Bot and a separate speech model. A native speech model could work directly with vocal tone. This pipeline loses that signal when it transcribes speech. In exchange the same Bot controls conversation history, text, approvals and tool execution. A caller can change voices without changing the Bot.

The Bot receives a request for a short, conversational answer. Skydocked waits for a committed assistant message. It skips fenced code, keeps link labels, and substitutes “link” for a web address. This changes the speech copy only. It asks for the next passage while playing the current one. It can play one passage before the entire answer has been synthesized. It cannot start reading uncommitted tokens, and each individual synthesis request returns a complete PCM buffer.

The model determines intonation, stress and pauses. Skydocked preserves punctuation and passes the chosen speed to the synthesizer. A greeting of a few words can finish before the next sentence is ready on a CPU. For Kokoro and KittenTTS, Skydocked joins the first two sentences when the first is at most 16 characters and their combined text is at most 64 characters. This trades some startup time for uninterrupted playback of a short reply. The runtime cut the pauses between sentences to a fifth, so Skydocked now asks for [about half a second](offline/README.md#pauses). No model in the library provides an emotion control.

## What the providers document

| Service | Published behavior | Implication for Skydocked |
|---|---|---|
| [ChatGPT Voice](https://help.openai.com/en/articles/8400625-voice-mode-faq) and [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime) | Realtime supports native speech, server and [semantic turn detection](https://developers.openai.com/api/docs/guides/realtime-vad). With WebSockets the client reports how much audio played on [interruption](https://developers.openai.com/api/docs/guides/realtime-conversations). | Stop local playback immediately. Skydocked keeps the complete committed answer in history, even when some of it went unheard. |
| [Grok Voice Agent](https://docs.grok.com/developers/model-capabilities/audio/voice-agent) | xAI exposes a realtime WebSocket conversation with server detection or manual turn boundaries. | Separate speech onset, end of speech and the final transcript. An empty transcript can resume paused playback. |
| [DeepSeek](https://api-docs.deepseek.com/) | The text API reviewed here does not specify a realtime voice transport. The consumer app's speech stack is unknown. | A text model can supply the reply between a recognizer and a voice. A remote chat request still leaves the computer. |
| [OpenRouter](https://openrouter.ai/docs/features/multimodal/audio) | Routes audio requests to providers with different input and output capabilities. | A routing service does not establish which voice model a particular chat uses. Offline mode excludes these requests. |
| [Gemini Live](https://ai.google.dev/gemini-api/docs/live) | Streams audio and signals interruption. Native audio models can respond to expression in the input. | Discard queued speech once the user takes the floor. Use headphones when the audio server cannot remove echo. |
| [ElevenLabs Agents](https://elevenlabs.io/docs/agents-platform/overview) | Combines turn detection and voice generation with a conversation model. Its [speech models](https://elevenlabs.io/docs/overview/models) offer different quality and latency tradeoffs. | Time to first audible sound includes recognition, model inference, synthesis and playback. A published synthesis latency covers only part of that wait. |

## OpenClaw source comparison

OpenClaw [documents separate realtime and STT/TTS modes](https://github.com/openclaw/openclaw/blob/8191e7e5e69ff5c215df92f2ef22c2f4c03ffef6/docs/gateway/config-agents/messages-and-talk.md). Its [macOS Talk relay](https://github.com/openclaw/openclaw/blob/8191e7e5e69ff5c215df92f2ef22c2f4c03ffef6/docs/nodes/talk/macos-relay.md) waits for a completed answer. Its [local CLI plugin](https://github.com/openclaw/openclaw/blob/8191e7e5e69ff5c215df92f2ef22c2f4c03ffef6/extensions/tts-local-cli/README.md) delegates speech to an installed program. Skydocked downloads a pinned runtime so that setup needs no shell commands.

The [OpenAI protocol adapter](https://github.com/openclaw/openclaw/blob/8191e7e5e69ff5c215df92f2ef22c2f4c03ffef6/extensions/openai/realtime-voice-protocol.ts) cancels the response, truncates the item at the played duration and clears queued audio. Its [session policy](https://github.com/openclaw/openclaw/blob/8191e7e5e69ff5c215df92f2ef22c2f4c03ffef6/extensions/openai/realtime-voice-session-policy.ts) guards the first 250 ms against false interruptions. Skydocked pauses immediately at speech onset, then uses recognition to decide whether to discard the remainder. A new utterance cannot approve a tool. Offline calls disable tools altogether.

## Local candidates

The table reports upstream claims and license summaries. The [measurements](offline/README.md) and the [first comparison](bakeoff/README.md) are separate. Voice recordings, weights and inference code can have different terms. Check each before redistribution.

| Engine | Code | Weights | Streaming and hardware (claim) | Fit |
|---|---|---|---|---|
| [Kokoro 82M](https://github.com/thewh1teagle/kokoro-onnx/blob/7b80126c31069cb145a7abf3935f37dd9362a3c6/README.md) | MIT (onnx port) | Apache-2.0 | About 300 MB, 110 MB quantized. Near real time on an M1. | Offered at full precision. INT8 fell behind playback |
| [Piper](https://github.com/OHF-Voice/piper1-gpl/blob/5c537beb366e6bec94f217a8a8953362d68b9922/docs/LICENSING.md) | GPL-3.0-or-later | Per voice. Project grants nothing. Fine-tune chains carry dataset terms. | Very fast on CPU (measured earlier). | Kristin, via sherpa-onnx |
| [Pocket TTS](https://github.com/kyutai-labs/pocket-tts/blob/796abfa0037a4172e9334566b3cfbf6df8eec240/README.md) | MIT | CC-BY-4.0, gated on Hugging Face. [Voice files](https://huggingface.co/kyutai/tts-voices) mix CC0, CC-BY and CC-BY-NC. | 100M params. CPU, two cores. Streaming. ~200 ms first chunk. Small English models down to 1.9M. Runs through sherpa-onnx. | Not offered. More words misheard, 600 MiB, and a license for each voice |
| [KittenTTS nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8) | Apache-2.0 | Apache-2.0 | 15M params, 25 MB. CPU. | Offered as the smallest download |
| [Chatterbox](https://github.com/resemble-ai/chatterbox/blob/cc812d31d4a9b05452a1b906b086f5417a4cbd4a/README.md) | MIT | MIT | Nano 110M claims 3x real time on 8 CPU cores. Turbo 350M. README says retired and unmaintained as of August 2026. | Maintenance risk. |
| [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS/blob/022e286b98fbec7e1e916cb940cdf532cd9f488e/README.md) | Apache-2.0 | Apache-2.0 | 0.6B and 1.7B. Claims 97 ms end-to-end streaming. Recommends FlashAttention 2. vLLM-Omni is offline only. | No GPU available for verification. |
| [Fish Speech S2 Pro](https://github.com/fishaudio/fish-speech/blob/0f8a12e8a651062fdee9c33a894bdccd3a8513f1/LICENSE) | Fish Audio Community License | Fish Audio Research License | 4B. RTF 0.195 and ~100 ms first audio on an H200. | Not for desktops |
| [F5-TTS](https://github.com/SWivid/F5-TTS/blob/be7dfb6215f44f18c0a74d05f4574fb42e0f3ca2/README.md) | MIT | CC-BY-NC | GPU. Latency table is on an L20. | No, non-commercial weights |
| [StyleTTS2](https://github.com/yl4579/StyleTTS2/blob/5cedc71c333f8d8b8551ca59378bdcc7af4c9529/README.md) | MIT | Must disclose synthetic speech unless you hold voice permission | Main repo has no inference package. The importable one is GPL. | No |
| [Dia 1.6B](https://github.com/nari-labs/dia/blob/876125e461a03b157ec905b0fe8b57a0f8b9e7a0/README.md) | Apache-2.0 | Apache-2.0 | GPU tested only. ~4.4 GB VRAM at bf16, about 2.1x real time with compile. No streaming mentioned. | No. Dialogue model. |
| [Orpheus 3B](https://github.com/canopyai/Orpheus-TTS/blob/e64661fe6d02c414fc77c53578c9d64082614861/README.md) | Apache-2.0 | Apache-2.0, gated | ~200 ms streaming claim. A llama.cpp no-GPU path exists. VRAM not stated. | Maybe on a GPU. Unmeasured. |
| [Moshi](https://github.com/kyutai-labs/moshi/blob/e6a55d2722a65870ef52a6c9f6ecfc0e90f38362/README.md) | Apache-2.0 | CC-BY-4.0 | Full duplex speech model. 160 ms theoretical, ~200 ms on an L4. PyTorch needs 24 GB. MLX int4 and int8 exist. | No. It answers for itself, so it is design B. |

Skydocked downloads [sherpa-onnx archives](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) directly. It uses the sherpa C API for every pack. It does not bundle the separate Piper CLI, recordings or weights. The [Kristin model card](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/kristin/medium/MODEL_CARD) describes training from scratch on public-domain LibriVox material. We excluded Lessac because the model card points to [research-only training data](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html). The [Kokoro model card](https://huggingface.co/hexgrad/Kokoro-82M) identifies the Apache 2.0 license. The v1.1 speaker bank uses other indices than v1.0, so Skydocked retains the original Maple voice for existing installations.

A streaming GPU model would need tested drivers, memory limits and a compatible distributable runtime. An earlier test measured Qwen3-TTS 0.6B on an RTX 3070 at 1.41 seconds for each second of speech, which is too slow for a call. There are no ROCm or Apple Silicon measurements. None of the performance claims in the table establish a listener preference.
