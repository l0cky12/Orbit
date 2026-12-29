import type { SpeechEngine } from "./config";
import { passagesOf, speechText, type SpeechProvider } from "./read-aloud";

export type CallMode = "offline" | "standard";
export type CallInput =
  | { kind: "speech" | "silence" }
  /** `goesOn` says that the text begins with the last one, because the caller had only paused. */
  | { kind: "transcript"; text: string; goesOn?: boolean }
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

/** What the Bot says and does during a call. agentd gives each finished sentence while the model still writes the next one. */
export type CallUpdate =
  | { readonly kind: "say"; readonly turnId: string; readonly text: string }
  | { readonly kind: "waiting" | "resumed"; readonly turnId: string }
  | { readonly kind: "ended"; readonly turnId: string; readonly status: "completed" | "failed" | "cancelled" }
  | { readonly kind: "over" };
export interface CallTurn {
  readonly turnId: string;
  readonly text: string;
  /** What the caller heard of an answer that these words cut off. */
  readonly heard?: string;
  /** The caller only went on with the same sentence, and `text` holds all of it. */
  readonly joins?: boolean;
}
export type CallReport = { readonly state: "ready"; readonly text: string } | { readonly state: "writing" } | { readonly state: "failed"; readonly reason: string };

export interface CallVoice {
  say(sentences: readonly string[]): void;
  pause(): void;
  resume(): void;
  /** Drops everything that is not heard yet, and gives what was. `null` means that nothing was left to drop. */
  cut(): string | null;
  /** Whether any of the current answer was heard. */
  readonly wasHeard: boolean;
  readonly isBusy: boolean;
  /** Forgets the last answer, so that the next one starts fresh. */
  next(): void;
}

interface CallIO {
  readonly voice: CallVoice;
  send(turn: CallTurn): Promise<void>;
  status(label: string): void;
  fail(error: unknown): void;
}

const ANSWERS_WITHIN_MS = 90_000;

const textOf = ({ before, sentence }: { readonly before: string; readonly sentence: string }) => (before ? `${before} ${sentence}` : sentence);

/** Turns what the microphone and agentd report into messages and speech. Only an answer to this call is spoken. */
export function conversation({ voice, send, status, fail: report }: CallIO) {
  /** `before` is what the turn already held when its last sentence, `sentence`, began. */
  let turn: { readonly id: string; readonly before: string; readonly sentence: string; waiting: boolean; ended: boolean } | null = null;
  let closed = false;
  let muted = false;
  let hearing = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fail = (error: unknown) => {
    if (!closed) report(error);
  };
  function watch() {
    clearTimeout(timer);
    if (turn && !turn.waiting && !turn.ended) {
      timer = setTimeout(() => fail(new Error("The bot stopped responding. Check the conversation before trying again.")), ANSWERS_WITHIN_MS);
    }
  }
  const label = () => (hearing ? "Hearing you" : turn?.waiting ? "Review in chat" : voice.isBusy ? "Speaking" : turn && !turn.ended ? "Thinking" : "Listening");
  const show = () => {
    if (!closed) status(label());
  };

  function hear(said: string, goesOn: boolean) {
    const last = turn;
    // A noise after the sentence, and not another word.
    if (goesOn && said === last?.sentence) return;
    // Someone who pauses has not been answered yet, so their words belong together.
    const joins = last !== null && !voice.wasHeard && (!last.ended || voice.isBusy);
    const heard = voice.cut();
    voice.next();
    const held = joins ? (goesOn ? last.before : textOf(last)) : "";
    // Once the answer was heard, only the new words count.
    const sentence = goesOn && !joins && last && said.startsWith(last.sentence) ? said.slice(last.sentence.length).trim() : said;
    turn = { id: crypto.randomUUID(), before: held, sentence, waiting: false, ended: false };
    const mine = turn;
    send({ turnId: mine.id, text: textOf(mine), ...(joins ? { joins } : heard !== null && { heard }) }).catch((error: unknown) => {
      if (turn === mine) fail(error);
    });
  }

  return {
    /** The voice started, or has nothing left to say. */
    spoke: show,
    update(update: CallUpdate) {
      if (closed) return;
      if (update.kind === "over") return fail(new Error("The call ended. Start a new one to go on."));
      if (update.turnId !== turn?.id) return;
      switch (update.kind) {
        case "say": {
          const sentences = spokenSentences(update.text);
          if (sentences.length > 0) voice.say(sentences);
          break;
        }
        case "waiting":
        case "resumed":
          turn.waiting = update.kind === "waiting";
          break;
        case "ended":
          turn.ended = true;
          turn.waiting = false;
          if (update.status === "failed") return fail(new Error("The bot could not reply. Check its model in Settings, then call again."));
          break;
      }
      watch();
      show();
    },
    input(input: CallInput) {
      if (closed) return;
      if (input.kind === "error") return fail(new Error(input.message));
      if (muted) return;
      // A brief noise can trigger detection. It only holds the voice, and words replace the answer.
      if (input.kind === "speech") {
        if (++hearing === 1) voice.pause();
        return show();
      }
      hearing = Math.max(0, hearing - 1);
      const text = input.kind === "transcript" ? input.text.trim() : "";
      // Speech never answers an approval card.
      if (text && !turn?.waiting) hear(text, input.kind === "transcript" && input.goesOn === true);
      if (!hearing) voice.resume();
      watch();
      show();
    },
    mute(value: boolean) {
      muted = value;
      if (!muted || !hearing) return;
      hearing = 0;
      voice.resume();
      show();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      voice.cut();
    },
  };
}
