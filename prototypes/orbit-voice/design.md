# Desktop call design for evaluation

Pre-implementation design alternatives at 1a139a7c. The branch uses approach A with committed text, pause on speech onset and cancellation after a transcript. See the [desktop report](README.md) for measured behavior and deviations.

## A. Desktop coordinates one existing bot turn at a time

```ts
type Ticket = { callId: string, botId: string, turnId: string, epoch: number }
type Voice = { provider: string, voiceId: string, speed: number }
type Plan = { recognition: Engine, bot: Selection, speech: Voice, offline: boolean }
interface Capture { listen(onFrame: (pcm16: Int16Array) => void): () => void }
interface Bot { submit(t: Ticket, transcript: string): Promise<'accepted'|'refused'>
                stop(t: Ticket): Promise<void> }
interface Output { enqueue(t: Ticket, offset: number, text: string): void
                   flush(): void }
```

In app/src/core/voice/call.ts, a pure reducer owns call ID, fixed bot, epoch, active turn and one pending utterance. Listening and playback can overlap. Tauri owns devices and the recorder lease shared with dictation and tests. One speaker queue in native/speaking.ts owns output, shared with Read aloud. A dedicated local worker keeps models warm. Shutdown closes device handles even if the window disappears.

Use speech onset after echo cancellation to flush audio locally, invalidate the epoch and abort synthesis. Cancel only the ticket's own turn. Hold the next submission until settlement. A late acceptance after hangup still needs a targeted stop. Never retry an ambiguous tool submission. Mute discards pending input. End on device loss, bot switch or route change. Refuse automatic speaker interruption without echo control.

app/src/native/core.ts:324 already assigns turn IDs and forwards instructions and selection. Extract its submit path with explicit acknowledgement. Keep history, tools, approvals and terminal events in src/engine.ts. src/provider.ts:20 exposes complete replies. src/openai-compat.ts:137 collects deltas internally. Prototype optional stable sentence events alongside final replies. Never voice reasoning, tool arguments or speculative tool outcomes. Track delivered offsets to prevent repeats. Fall back to committed assistant text. Keep interrupted text history policy open for the owner.

Resolve a single voice profile for speech and reading. Preserve Off, playback speed and Quick Chat restrictions. Validate the entire offline plan in agentd including actual endpoints, cleanup, summarization, tools and locally installed voices. Block remote routes and egress, never auto-switch. Show the data sent by each explicitly enabled hosted stage.

## B. Voice provider runs a second conversation

```ts
interface Duplex { open(sessionId: string, voice: Voice): Promise<Line> }
interface Line { hear(pcm24: Int16Array): void; interrupt(): void; hangUp(): void }
```

src/live-call/calls.ts already frames 24 kHz audio, but src/daemon.ts:229 installs an echo line. Replacing it with provider-owned dialogue would give the provider control over responses. There is no turn identity, proof of exact text, or existing approval flow in that audio interface. Reject it for ordinary calls. A native backend that can take external replies and render them faithfully can compete as a speech adapter.

## Decision record

Three independent sketches and a separate review favored desktop control. Combine their strongest safeguards. Wait for settlement before submitting another turn, check every offline route, and share one audio queue. Require exact-turn stop instead of stopping whichever turn is visible. Test late acceptance, replay, interrupted synthesis, network denial and capture teardown.

The lab measures model and scheduling choices independently of Skydocked. It must not claim live device, provider or application performance.

## What the prototype changed

The desktop [build switch](../../app/src/ui/build.ts) leads to [a toast](../../app/src/ui/actions.ts) before a call can begin. The daemon installs [loopback](../../src/live-call/loopback.ts) in [daemon.ts](../../src/daemon.ts). Flipping that switch would not produce a bot conversation.

The full Skydocked model request is expensive even on a GPU. Prepare the local model on call start. Where a local backend can cache a prompt without executing a turn, prepare the stable instructions and tools in that backend while the user begins to speak. Scope any cache to the selected bot, session, permissions, model, persona and context revision. Invalidate it on changes. Never emit a user message, call a tool or write history during preparation. Do not pre-send context to a paid endpoint. Expose the preparation delay instead of counting it as a speedup when the caller has to wait for it.

Start with committed text split into sentences using the existing [passage code](../../app/src/core/voice/read-aloud.ts). If the provider can guarantee that an earlier sentence is final user-visible text, synthesize it while generation continues. If a provider can revise or reject that text, wait. Test abbreviations, numbers, Markdown, hidden reasoning and text before tool requests. The prototype's punctuation heuristic is unsafe for general use. Confirmed text can still be rendered one sentence at a time when live deltas are unavailable.

The existing [API key manager](../../src/api-keys.ts) reads environment variables and saved secrets. Reuse its status, validation and redaction. Do not describe those files as OS keychain storage. Keep long-lived credentials out of the webview, audio worker, logs and provider error messages. Ensure recorder permission, device presence and route validation succeed before opening a stream. A call must never dismiss a permission card.
