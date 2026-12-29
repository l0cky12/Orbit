import type { AgentEvent } from "../agent-event";
import type { SpeechEngine } from "./config";
import { passagesOf, speechText, type SpeechProvider } from "./read-aloud";

export type CallMode = "offline" | "standard";
export type CallInput =
  | { kind: "speech" | "silence" }
  | { kind: "transcript"; text: string }
  | { kind: "error"; message: string };

export function checkRoute(mode: CallMode, engine: SpeechEngine, speech: SpeechProvider) {
  if (speech === "off") throw new Error("Choose a speech provider in Settings › Voice › Read aloud first.");
  if (mode === "offline" && (engine.runtime !== "model" || speech !== "kokoro")) {
    throw new Error("Offline calls need a downloaded recognition model and a downloaded voice. Check Settings › Voice.");
  }
}

export function spokenSentences(markdown: string) {
  const text = speechText(markdown.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:[-+*]|#{1,6}|>+)\s+/gm, "")
    .replace(/[*_`]/g, "").replace(/\s*\|\s*/g, ", ").trim());
  const sentences: string[] = [];
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
    // A period in a title is not a pause. Leave the pronunciation to the voice.
    const last = sentences.at(-1);
    if (last && /\b(?:Dr|Mr|Mrs|Ms|Prof|St)\.\s*$/i.test(last)) sentences[sentences.length - 1] += segment;
    else sentences.push(segment);
  }
  return sentences.flatMap((line) => passagesOf(line).map(({ start, end }) => line.slice(start, end).trim()));
}

interface CallIO {
  send(turnId: string, text: string, owner?: string): Promise<void>;
  stop(turnId: string): Promise<void>;
  play(sentences: readonly string[], ended: () => void): { stop(): void; pause(): void; resume(): void };
  status(label: string): void;
  fail(error: unknown): void;
}

interface Turn {
  id: string;
  started: boolean;
  accepted: boolean;
  interrupted: boolean;
  stopping: boolean;
  waiting: Set<string>;
  tools: Set<string>;
}

/** Only a turn started by this call can speak or be stopped by the microphone. */
export function conversation(io: CallIO) {
  let turn: Turn | null = null;
  let background: Turn | null = null;
  const later: string[][] = [];
  let pending = "";
  let closed = false;
  let muted = false;
  let lastSeq = -1;
  let audio: { stop(): void; pause(): void; resume(): void } | null = null;
  let generation = 0;
  let hearing = 0;
  const queue: string[][] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fail = (error: unknown) => {
    if (!closed) io.fail(error);
  };
  function watchdog() {
    clearTimeout(timer);
    if (turn && !turn.waiting.size && !turn.started) {
      timer = setTimeout(() => fail(new Error("The bot stopped responding. Check the conversation before trying again.")), 90_000);
    }
  }

  function playNext() {
    if (hearing) return;
    const sentences = queue.shift();
    if (!sentences) {
      if (!turn) io.status(background?.waiting.size ? "Review in chat" : background ? "Thinking" : "Listening");
      return;
    }
    const current = ++generation;
    io.status("Speaking");
    audio = io.play(sentences, () => {
      if (closed || generation !== current) return;
      audio = null;
      playNext();
    });
  }

  function silence() {
    generation++;
    queue.length = 0;
    audio?.stop();
    audio = null;
  }

  // Capture can win the race with both the POST response and the event stream.
  function stopWhenAccepted(active: Turn) {
    if (!active.interrupted || active.stopping || !(active.started || active.accepted)) return;
    active.stopping = true;
    void io.stop(active.id).catch((error: unknown) => {
      if (turn === active) fail(error);
    });
  }

  function interrupt() {
    silence();
    if (!turn || turn.waiting.size) return;
    turn.interrupted = true;
    stopWhenAccepted(turn);
  }

  function dispatch() {
    if (closed || muted || turn || !pending) return;
    const active: Turn = { id: crypto.randomUUID(), started: false, accepted: false, interrupted: false, stopping: false, waiting: new Set(), tools: new Set() };
    turn = active;
    const text = pending;
    pending = "";
    io.status("Thinking");
    watchdog();
    io.send(active.id, text, background?.id).then(() => {
      if (turn !== active) return;
      active.accepted = true;
      stopWhenAccepted(active);
    }, (error: unknown) => {
      if (turn === active && !active.started) fail(error);
    });
  }

  function event(value: AgentEvent) {
    if (closed || (!turn && !background) || value.kind === "assistant_draft" || value.seq <= lastSeq) return;
    lastSeq = value.seq;
    const owner = background && value.turnId === background.id ? background : turn;
    if (!owner || (value.turnId && value.turnId !== owner.id)) return;
    if (value.kind === "turn_started") {
      owner.started = true;
      stopWhenAccepted(owner);
    }
    if (!owner.started) return;
    if (value.kind === "tool_started") owner.tools.add(value.callId);
    if (value.kind === "waiting_approval" || (value.kind === "tool_call" && value.access === "needs_approval" && value.policyReason === undefined)) {
      owner.waiting.add(value.callId);
      if (owner === turn) pending = "";
      io.status("Review in chat");
    } else if (value.kind === "approval_decided" || value.kind === "tool_result") {
      owner.waiting.delete(value.callId);
      if (value.kind === "tool_result") owner.tools.delete(value.callId);
      if (!owner.waiting.size && !audio) io.status("Thinking");
    } else if (!owner.interrupted && value.kind === "assistant_message") {
      const sentences = value.content.flatMap((part) => part.type === "text" && part.text ? spokenSentences(part.text) : []);
      if (sentences.length) (owner === background && turn ? later : queue).push(sentences);
      if (!audio && queue.length) playNext();
    } else if (value.kind === "turn_ended") {
      if (owner === background) {
        background = null;
        if (value.status !== "completed") later.length = 0;
      } else {
        turn = null;
        clearTimeout(timer);
        if (value.status !== "completed") silence();
        if (value.status === "failed" && !owner.interrupted && !background) return fail(new Error("The bot could not reply. Check the conversation."));
        if (!pending) queue.push(...later.splice(0));
        dispatch();
      }
      if (!audio && !hearing) resume();
    }
    watchdog();
  }

  function resume() {
    if (hearing || closed) return;
    if (audio) {
      audio.resume();
      io.status("Speaking");
    } else if (queue.length) playNext();
    else io.status((turn ?? background)?.waiting.size ? "Review in chat" : turn || background ? "Thinking" : "Listening");
  }

  return {
    event,
    input(input: CallInput) {
      if (closed) return;
      if (input.kind === "error") return fail(new Error(input.message));
      if (muted) return;
      // A brief noise can trigger detection. Only words can cancel a bot turn.
      if (input.kind === "speech") {
        if (++hearing === 1) audio?.pause();
        if (!turn?.waiting.size) io.status("Hearing you");
        return;
      }
      hearing = Math.max(0, hearing - 1);
      if (input.kind !== "transcript" || !input.text.trim()) return resume();
      // Leave short acknowledgements at the review card. Even a longer spoken
      // response runs without tools and can never decide the pending action.
      if ((turn ?? background)?.waiting.size && /^(yes|no|ok|okay|approve|deny)[.!]?$/i.test(input.text.trim())) return resume();
      if (turn && (turn.tools.size || turn.waiting.size)) {
        background = turn;
        turn = null;
      }
      interrupt();
      pending = [pending, input.text.trim()].filter(Boolean).join(" ");
      dispatch();
    },
    mute(value: boolean) {
      muted = value;
      if (muted) {
        pending = "";
        if (hearing) {
          hearing = 0;
          resume();
        }
      }
    },
    close() {
      closed = true;
      clearTimeout(timer);
      pending = "";
      interrupt();
      if (background && !background.waiting.size) {
        background.interrupted = true;
        stopWhenAccepted(background);
      }
    },
  };
}
