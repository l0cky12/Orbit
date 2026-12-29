# Voice providers for Skydocked

Documentation and public USD list prices checked December 26, 2026. These examples use different billing units. Minutes of connected time, output characters and tokens do not measure the same work. Budget separately for the existing bot. Verify prices and availability against the account before release. No requests used private credentials or paid endpoints.

## Available in Settings > Voice

Pick recognition in Settings > Voice and the voice of each Bot in its side panel. Keys use agentd's existing provider key store. Environment keys take precedence. Keys saved here live in the user-only secrets.json file, which is unencrypted. The UI reads configuration status, never a saved key. Consumer chat subscriptions and existing CLI sign-ins do not grant speech API access. No supported delegated consumer sign-in for these speech endpoints was established. Use API keys.

| Provider | Recognition | Read aloud and calls |
|---|---|---|
| xAI | Grok Voice Transcribe 2.0 | The voices of the account, Eve first |
| Google | Unavailable | Gemini Flash TTS, 30 voices, Kore first |
| OpenAI | gpt-transcribe | Unavailable |
| ElevenLabs | Scribe v2 | Flash v2.5, the voices of the account, George first |
| Deepgram | Nova-3 | Aura-2, 41 English voices, Thalia first |

[Recognition requests](../../src/speech.ts) and [playback requests](../../src/voice/speech.ts) use separate adapters. The rates below include comparison services such as live transcription. Check the exact model on each linked pricing page. The app submits individual utterances and buffers each spoken passage.

| Provider | Best fit for the selected bot | Published price examples |
|---|---|---|
| xAI | Reuse the stored bearer key. [TTS](https://docs.x.ai/developers/model-capabilities/audio/text-to-speech) supports exact text and a streaming option. Keep [speech to speech](https://docs.x.ai/developers/model-capabilities/audio/voice-agent) separate because it generates replies. | [Rates](https://docs.x.ai/developers/models) list $15 per million characters, $0.20 per hour for streaming recognition and $0.08 per minute of speech to speech. |
| Google | Use [Gemini 3.8 Flash TTS](https://ai.google.dev/gemini-api/docs/speech-generation) for reading the bot's answer. Verify the current API version and PCM framing. [Live](https://ai.google.dev/gemini-api/docs/live) can manage conversation and overlap, which changes who answers. Use a server-side [API key](https://ai.google.dev/gemini-api/docs/api-key). | [Rates](https://ai.google.dev/gemini-api/docs/pricing) list $0.50 per million text tokens in and $9 per million audio tokens out through Dec 31. They rise to $1 and $18 on Jan 1, 2027. Gemini Live Duplex 1 audio lists $0.09 per connected minute. |
| OpenAI | Keep [transcription](https://developers.openai.com/api/docs/guides/speech-to-text). Evaluate [Realtime](https://developers.openai.com/api/docs/guides/realtime) with API credentials or a short-lived client secret. The [speech guide](https://developers.openai.com/api/docs/guides/text-to-speech) and [retirement notice](https://developers.openai.com/api/docs/deprecations) give Jan 6, 2027 for the old speech models. Test whether the replacement reads external text faithfully before offering a shared voice. | [Rates](https://developers.openai.com/api/docs/pricing) list $10 input and $20 output per million audio tokens for gpt-realtime-2.1-mini, plus text usage. |
| ElevenLabs | Reuse the xi-api-key stored for recognition. Compare [streaming synthesis](https://elevenlabs.io/docs/api-reference/text-to-speech/stream) with Kokoro using the same lines. Check account access to the chosen voice. [Speech recognition](https://elevenlabs.io/docs/overview/capabilities/speech-to-text) is independent. | [Rates](https://elevenlabs.io/pricing/api) list $0.04 per thousand characters for Flash or Turbo and $0.22 per hour for Scribe v3 Live. |
| Deepgram | Keep the Token key in agentd. Compare [Aura streaming](https://developers.deepgram.com/docs/tts-websocket) and recognition as separate services. [Voice Agent](https://developers.deepgram.com/docs/voice-agent) also orchestrates the model, which requires a separate compatibility check. | [Rates](https://deepgram.com/pricing) list $0.030 per thousand characters for Aura-2 and $0.0065 per minute for English Flux. Standard Voice Agent lists $0.075 per minute. |

## Data flow and failure cases

- Local recognition plus hosted speech sends reply text to the voice provider. Hosted recognition sends audio to the recognizer. A remote chat model receives the conversation even if both speech components run locally.
- Show those destinations before a call. For fully offline mode require installed models, verified local endpoints and an enforceable no-egress policy for the turn, including cleanup, memory processing and network tools. Fail before capture when the chosen bot cannot comply.
- Reuse existing approval cards. Do not let a voice provider grant permissions. On a provider timeout or quota error, stop that stage and show the failure. Do not silently retry a tool turn, change provider or send private audio elsewhere.
- Probe each adapter with synthetic audio and a test account before claiming it works. Test revoked keys, quota exhaustion, interrupted downloads and cancellation mid-stream. The lab's hybrid test uses a local imitation of xAI. It checks request boundaries and byte transport only.

## Native speech

[Moshi](https://raw.githubusercontent.com/kyutai-labs/moshi/main/README.md) integrates dialogue and audio. Its reference PyTorch path calls for about 24 GB of GPU memory. Its weights use CC BY 4.0. The machine here exposes an 8 GB NVIDIA card. A native speech model could make interruptions feel better, but it can also change what the bot says. The transport test demonstrates that Skydocked's current audio line returns the caller's own samples. It has no identity for a bot turn or approval event. No live speech-to-speech model or paid service was benchmarked. Reconsider native generation only after proving bot parity and faithful text rendering, or if the owner wants a different assistant.
