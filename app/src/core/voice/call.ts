import type { SpeechEngine } from "./config";
import { passagesOf, speechText, type SpeechProvider } from "./read-aloud";

export type CallMode = "offline" | "standard";
export type CallInput =
  | { kind: "speech" | "silence" }
  /** `goesOn` says that the text begins with the last one, because the caller had only paused. */
  | { kind: "transcript"; text: string; goesOn?: boolean }
  | { kind: "error"; message: string };

export function checkRoute(mode: CallMode, engine: SpeechEngine, speech: SpeechProvider) {
  if (speech === "off") throw new Error("Choose a voice for this Bot first.");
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
  | { readonly kind: "waiting" | "acting" | "resumed"; readonly turnId: string }
  | { readonly kind: "ended"; readonly turnId: string; readonly status: "completed" | "failed" | "cancelled" }
  | { readonly kind: "over" };
export interface CallTurn {
  readonly turnId: string;
  readonly text: string;
  /** What the caller heard of an answer that these words cut off. */
  readonly heard?: string;
  /** The caller only went on with the same sentence, and `text` holds all of it. */
  readonly joins?: boolean;
  /** An action for an earlier request still runs or waits for approval. Leave it alone and answer this next to it. */
  readonly aside?: boolean;
}
export type CallReport = { readonly state: "ready"; readonly text: string } | { readonly state: "writing" } | { readonly state: "failed"; readonly reason: string };

/** What a call is doing, in the words that the user reads. */
export type CallStatus = "Connecting" | "Listening" | "Hearing you" | "Thinking" | "Still working" | "Speaking" | "Review in chat";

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
  status(label: CallStatus): void;
  hangUp(): void;
  fail(error: unknown): void;
}

const LONG_SILENCE_MS = 90_000;

/** These words alone answer a card or stop an action. They are no question on the side. */
const ANSWERS_CARD = /^(yes|no|ok|okay|approve|deny|stop|cancel|never ?mind)[.!]?$/i;
const STOPS_ACTION = /^(please )?(stop|cancel|never ?mind)( (it|that|this))?( please)?[.!]?$/i;
/** Thanks and goodbyes ask for nothing, so they must not replace work that still runs. */
const POLITE = /^(?:(?:ok(?:ay)?|all ?right|great|perfect|cool|nice|awesome|sounds good|got it|that['’]?s all(?: for now)?|thanks?(?: a lot| so much)?|thank you(?: so much| very much)?|(?:good)?bye|see you|talk to you)(?: (?:later|soon|then))?[\s,.!-]*)+$/i;

interface Turn {
  readonly id: string;
  /** What the turn already held when its last sentence, `sentence`, began. */
  readonly before: string;
  readonly sentence: string;
  state: "thinking" | "acting" | "waiting" | "ended";
}
const textOf = ({ before, sentence }: Turn) => (before ? `${before} ${sentence}` : sentence);

/** Turns what the microphone and agentd report into messages and speech. Only an answer to this call is spoken. */
export function conversation({ voice, send, status, hangUp, fail: report }: CallIO) {
  let turn: Turn | null = null;
  /** The request whose action still ran when the caller asked something else. `later` is its answer, held until the caller has the other one. */
  let owner: (Turn & { later: string[] }) | null = null;
  let closed = false;
  let muted = false;
  let hearing = 0;
  /** The last words were only polite, so words that go on from them do not belong to the request before them. */
  let wasPolite = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The Bot has said nothing for long. agentd tells when an answer fails or the call is over, so silence alone is work. */
  let isLong = false;
  const fail = (error: unknown) => {
    if (!closed) report(error);
  };
  function watch() {
    clearTimeout(timer);
    isLong = false;
    if (turn?.state === "thinking" || (turn?.state === "ended" && owner?.state === "thinking")) {
      timer = setTimeout(() => {
        isLong = true;
        show();
      }, LONG_SILENCE_MS);
    }
  }
  const label = (): CallStatus => {
    const states = [turn?.state, owner?.state];
    if (hearing) return "Hearing you";
    if (turn?.state === "waiting") return "Review in chat";
    if (voice.isBusy) return "Speaking";
    if (states.includes("waiting") && turn?.state === "ended") return "Review in chat";
    return states.some((state) => state === "thinking" || state === "acting") ? (isLong ? "Still working" : "Thinking") : "Listening";
  };
  const show = () => {
    if (!closed) status(label());
  };

  function hear(said: string, continues: boolean) {
    const last = turn;
    const goesOn = continues && !wasPolite;
    wasPolite = POLITE.test(said) && last !== null && last.state !== "ended";
    if (wasPolite) return;
    // A noise after the sentence, and not another word.
    if (goesOn && said === last?.sentence) return;
    const busy = owner ?? (last?.state === "acting" || last?.state === "waiting" ? { ...last, later: [] } : null);
    if (busy?.state === "waiting" && (ANSWERS_CARD.test(said) || (goesOn && !owner))) return;
    // The end of a sentence that began before the action belongs to that request, and so does the wish to stop it.
    const isAside = busy !== null && busy.state !== "ended" && !(goesOn && !owner) && !(busy.state !== "waiting" && STOPS_ACTION.test(said));
    // Someone who pauses has not been answered yet, so their words belong together.
    const isSameLine = isAside === (owner !== null);
    const joins = last !== null && isSameLine && !voice.wasHeard && (last.state !== "ended" || voice.isBusy);
    const isUnheard = !isAside && (owner?.later.length ?? 0) > 0;
    const heard = voice.cut() ?? (isUnheard ? "" : null);
    voice.next();
    const held = joins ? (goesOn ? last.before : textOf(last)) : "";
    // Once the answer was heard, only the new words count.
    const sentence = goesOn && !joins && last && said.startsWith(last.sentence) ? said.slice(last.sentence.length).trim() : said;
    owner = isAside ? busy : null;
    const mine: Turn = { id: crypto.randomUUID(), before: held, sentence, state: "thinking" };
    turn = mine;
    send({ turnId: mine.id, text: textOf(mine), ...(joins ? { joins } : heard !== null && { heard }), ...(isAside && { aside: true }) }).catch((error: unknown) => {
      if (turn === mine) fail(error);
    });
  }

  /** The answer to the action follows the one on its side. */
  function sayLater() {
    if (turn?.state !== "ended" || !owner?.later.length) return;
    voice.say(owner.later.splice(0));
  }

  return {
    /** The voice started, or has nothing left to say. */
    spoke: show,
    update(update: CallUpdate) {
      if (closed) return;
      if (update.kind === "over") return fail(new Error("The call ended. Start a new one to go on."));
      const from = update.turnId === turn?.id ? turn : update.turnId === owner?.id ? owner : null;
      if (!from) return;
      switch (update.kind) {
        case "say": {
          const sentences = spokenSentences(update.text);
          if (from === owner) owner.later.push(...sentences);
          else if (sentences.length > 0) voice.say(sentences);
          break;
        }
        case "waiting":
        case "acting":
          from.state = update.kind;
          break;
        case "resumed":
          from.state = "thinking";
          break;
        case "ended":
          from.state = "ended";
          // An action goes on when only the question on its side has no answer.
          if (update.status === "failed" && (from === owner || !owner)) return fail(new Error("The bot could not reply. Check its model in Settings, then call again."));
          break;
      }
      sayLater();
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
      if (/^end\s+call[.!?]?$/i.test(text)) return hangUp();
      if (text) hear(text, input.kind === "transcript" && input.goesOn === true);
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
