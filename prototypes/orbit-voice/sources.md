# Local model choices

These are candidates for a desktop trial. All results in this directory concern English. None of the model cards establishes how natural a particular voice sounds to Skydocked users.

## What listens

- [Moonshine](https://github.com/moonshine-ai/moonshine) Tiny English uses about 44 MB of files in [Skydocked's catalog](../../app/src/core/voice/downloads.json). It was faster than [Whisper Tiny](https://github.com/openai/whisper) here, with fewer errors on clean and noisy recordings. Test unfamiliar names before trusting it with instructions. The transcription of “What should I pack” sometimes began with “which”.
- [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) supports multiple European languages. Its model card specifies CC BY 4.0. Skydocked already has a pinned int8 conversion. Prefer this exact version for the next round of testing. The older int8 conversion in the cache gave more errors. Any speed comparison across the two runs also includes different CPU affinity and machine load.
- [Silero VAD](https://github.com/snakers4/silero-vad) detects speech. It cannot tell the caller from an echo of the bot. Feed the actual rendered audio into [WebRTC Audio Processing](https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/) before detecting interruptions. Test moving speakers, fans and changing Bluetooth delay separately. A [semantic turn detector](https://docs.livekit.io/agents/build/turns/turn-detector/) is worth another trial if long pauses still split sentences. It adds another model and reads the transcript.

## What answers

The existing bot answers in Skydocked. [Qwen3](https://github.com/QwenLM/Qwen3) models stand in for users who selected a local bot. The test does not certify their tool use. Switching to a smaller language model for calls without consent could change permissions behavior and answer quality. A remote bot with local speech still sends text off the computer. Fully offline use requires a local bot and a separately enforced network boundary.

## What speaks

- [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) has Apache 2.0 weights. The [ONNX export](https://github.com/thewh1teagle/kokoro-onnx) ran well ahead of playback on the test CPU. It is worth listening to first. Review the phonemizer, eSpeak NG, voice files and runtime separately before redistribution.
- [Kristin](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/kristin/medium/MODEL_CARD) is the Piper voice in Skydocked. Its card names public-domain recordings. Lessac is out, because its recordings are for research only.
- [KittenTTS nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8) has Apache 2.0 weights and is the smallest download.
- [Piper](https://github.com/OHF-Voice/piper1-gpl) was much faster. An independent recognizer heard “IPE” for “API” in the rendered sample. This flags a listening check, not proof of a mispronunciation. Piper documents [engine and voice licensing](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/LICENSING.md) separately. The engine is GPL and a dataset license alone does not settle distribution rights for trained voices.
- [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) offers richer control. The stock full-utterance 0.6B path was slower than playback here. That does not predict a streaming implementation or a 5090. Check chunked generation, quality at sentence joins and GPU contention with the bot before recommending it.
- [Fish Audio S2 Pro](https://huggingface.co/fishaudio/s2-pro) has noncommercial terms on its model card. [Chatterbox](https://github.com/resemble-ai/chatterbox) labels the repository retired. Neither was selected for redistribution or benchmarked.

## Native audio

[Kyutai Moshi](https://github.com/kyutai-labs/moshi) and hosted duplex APIs can generate dialogue while the caller speaks. They control the response. Skydocked needs the same model, tools, conversation and approval decisions as typed chat. Evaluate voice-only rendering separately from changing the bot. See [provider research](providers.md) and [the call design](design.md).
