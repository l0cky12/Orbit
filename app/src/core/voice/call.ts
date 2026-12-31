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
  /** Whether the microphone can pick up the Bot, because nothing cancels its echo. */
  hearsItself(): boolean;
  send(turn: CallTurn): Promise<void>;
  status(label: CallStatus): void;
  hangUp(): void;
  fail(error: unknown): void;
}

const LONG_SILENCE_MS = 90_000;

/** These words alone answer a card or stop an action. They are no question on the side. */
const ANSWERS_CARD = /^(yes|no|ok|okay|approve|deny|stop|cancel|never ?mind)[.!]?$/i;
/** These words end an answer even when recognition got only one of them. */
const INTERRUPTS = /^(?:(?:please|ok(?:ay)?|hey|no),? )*(?:stop|wait|hold on|hang on|cancel|never ?mind|be quiet|shut up|that['’]s enough)\b/i;
/** Listeners say these while they go on listening. */
const NODS = /^(?:(?:m+|mm+-?hm+|h?m+|u+h+(?:-?huh)?|huh|um+|a+h+|o+h+|yeah|yes|yep|ok(?:ay)?|right|sure|cool|nice|got it|i see|thanks|thank you)[\s,.!?-]*)+$/i;
const STOPS_ACTION = /^(please )?(stop|cancel|never ?mind)( (it|that|this))?( please)?[.!]?$/i;
/** Thanks and goodbyes ask for nothing, so they must not replace work that still runs. */
const POLITE = /^(?:(?:ok(?:ay)?|all ?right|great|perfect|cool|nice|awesome|sounds good|got it|that['’]?s all(?: for now)?|thanks?(?: a lot| so much)?|thank you(?: so much| very much)?|(?:good)?bye|see you|talk to you)(?: (?:later|soon|then))?[\s,.!-]*)+$/i;

const asksNothing = (said: string) => NODS.test(said) || POLITE.test(said);

const ECHO_SHARE = 0.7;
const wordsOf = (text: string) => text.toLowerCase().replaceAll("’", "'").match(/[\p{L}\p{N}']+/gu) ?? [];
const sameWords = (one: string, other: string) => wordsOf(one).join(" ") === wordsOf(other).join(" ");

/** Whether nothing but a nod follows a sentence that was heard again. Recognition often makes "Mm." or "Thank you." of a noise. */
function addsNothing(said: string, before: string) {
  const [words, known] = [wordsOf(said), wordsOf(before)];
  return sameWords(words.slice(0, known.length).join(" "), before) && asksNothing(words.slice(known.length).join(" "));
}

/** Whether the microphone only picked up the Bot. Recognition mishears some of it, so most of the words in their order are enough. */
function isEcho(said: string, spoken: string) {
  const heard = wordsOf(said);
  let row = new Array<number>(heard.length + 1).fill(0);
  for (const word of wordsOf(spoken)) {
    const next = [0];
    heard.forEach((each, at) => next.push(each === word ? row[at]! + 1 : Math.max(row[at + 1]!, next[at]!)));
    row = next;
  }
  return heard.length > 0 && row.at(-1)! >= ECHO_SHARE * heard.length && !(heard.length < 3 && INTERRUPTS.test(said));
}

/** A lone word is mostly a nod, or a noise that recognition took for speech. */
const cutsIn = (said: string) => INTERRUPTS.test(said) || (wordsOf(said).length > 1 && !NODS.test(said));

interface Turn {
  readonly id: string;
  /** What the turn already held when its last sentence, `sentence`, began. */
  readonly before: string;
  readonly sentence: string;
  state: "thinking" | "acting" | "waiting" | "ended";
}
const textOf = ({ before, sentence }: Turn) => (before ? `${before} ${sentence}` : sentence);

/** Turns what the microphone and agentd report into messages and speech. Only an answer to this call is spoken. */
export function conversation({ voice, hearsItself, send, status, hangUp, fail: report }: CallIO) {
  let turn: Turn | null = null;
  /** The request whose action still ran when the caller asked something else. `later` is its answer, held until the caller has the other one. */
  let owner: (Turn & { later: string[] }) | null = null;
  let closed = false;
  let muted = false;
  let hearing = 0;
  /** What the voice was given for this answer. */
  let spoken = "";
  /** The caller began to talk while the answer could be heard. */
  let isOver = false;
  /** The last sentence that was said over the answer. */
  let overAnswer: { text: string; waits: boolean } | null = null;
  /** Sentences that were said over the answer. They are the next turn. */
  let held: string[] = [];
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
    if (hearing && !isOver) return "Hearing you";
    if (turn?.state === "waiting") return "Review in chat";
    if (voice.isBusy) return "Speaking";
    if (states.includes("waiting") && turn?.state === "ended") return "Review in chat";
    return states.some((state) => state === "thinking" || state === "acting") ? (isLong ? "Still working" : "Thinking") : "Listening";
  };
  const show = () => {
    if (!closed) status(label());
  };

  const isAnswering = () => voice.wasHeard && (voice.isBusy || turn?.state === "thinking");
  const say = (sentences: readonly string[]) => {
    spoken += ` ${sentences.join(" ")}`;
    voice.say(sentences);
  };

  /** What the caller says ends the answer. A noise, a nod or the voice of the Bot does not. A nod waits for the end, because it can answer a question. */
  function hearOver(said: string, goesOn: boolean) {
    const last = goesOn ? overAnswer : null;
    const before = goesOn ? (last?.text ?? turn?.sentence ?? "") : "";
    const fresh = said.startsWith(before) ? said.slice(before.length).trim() : said;
    if (!fresh) return;
    // Words that the Bot also used are no sign of an echo once the echo is cancelled.
    const waits = !hearsItself() || !isEcho(fresh, spoken);
    // The sentence goes on from a part that waits, so it counts as a whole.
    if (last?.waits) held.pop();
    const text = last?.waits ? said : fresh;
    if (waits && cutsIn(text)) {
      overAnswer = { text: said, waits: false };
      return hear(text, false, held.filter((each) => !POLITE.test(each)));
    }
    overAnswer = { text: said, waits: waits || last?.waits === true };
    if (overAnswer.waits) held.push(text);
  }

  function takeHeld() {
    if (closed || hearing || isAnswering()) return;
    // A nod answers a question and nothing else. A single word of the Bot is what is left of its echo.
    if (!/\?\s*$/.test(spoken)) held = held.filter((text) => !asksNothing(text) && !isEcho(text, spoken));
    const waited = held;
    held = [];
    const last = waited.at(-1);
    if (last === undefined) return;
    hear(last, false, waited.slice(0, -1));
    watch();
  }

  function hear(said: string, continues: boolean, earlier: readonly string[] = []) {
    const last = turn;
    // A noise or a nod while the Bot works must not start its work over.
    if ((last?.state === "thinking" || last?.state === "acting") && !voice.wasHeard && NODS.test(said) && earlier.length === 0) return;
    const goesOn = continues && !wasPolite;
    wasPolite = POLITE.test(said) && earlier.every(asksNothing) && last !== null && last.state !== "ended";
    if (wasPolite) return;
    // A noise after the sentence, and not another request. The second time, recognition can set other commas.
    if (goesOn && last && (sameWords(said, last.sentence) || addsNothing(said, last.sentence))) return;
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
    const before = joins ? (goesOn ? last.before : textOf(last)) : earlier.join(" ");
    // Once the answer was heard, only the new words count.
    const sentence = goesOn && !joins && last && said.startsWith(last.sentence) ? said.slice(last.sentence.length).trim() : said;
    owner = isAside ? busy : null;
    const mine: Turn = { id: crypto.randomUUID(), before, sentence, state: "thinking" };
    turn = mine;
    [spoken, overAnswer, held] = ["", null, []];
    send({ turnId: mine.id, text: textOf(mine), ...(joins ? { joins } : heard !== null && { heard }), ...(isAside && { aside: true }) }).catch((error: unknown) => {
      if (turn === mine) fail(error);
    });
  }

  /** The answer to the action follows the one on its side. */
  function sayLater() {
    if (turn?.state !== "ended" || !owner?.later.length) return;
    say(owner.later.splice(0));
  }

  return {
    /** The voice started, or has nothing left to say. */
    spoke() {
      takeHeld();
      show();
    },
    update(update: CallUpdate) {
      if (closed) return;
      if (update.kind === "over") return fail(new Error("The call ended. Start a new one to go on."));
      const from = update.turnId === turn?.id ? turn : update.turnId === owner?.id ? owner : null;
      if (!from) return;
      switch (update.kind) {
        case "say": {
          const sentences = spokenSentences(update.text);
          if (from === owner) owner.later.push(...sentences);
          else if (sentences.length > 0) say(sentences);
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
      takeHeld();
      watch();
      show();
    },
    input(input: CallInput) {
      if (closed) return;
      if (input.kind === "error") return fail(new Error(input.message));
      if (muted) return;
      // The caller goes first until the answer is heard. A brief noise only holds the voice.
      if (input.kind === "speech") {
        hearing++;
        isOver ||= isAnswering();
        if (!isOver) voice.pause();
        return show();
      }
      hearing = Math.max(0, hearing - 1);
      const text = input.kind === "transcript" ? input.text.trim() : "";
      if (/^end\s+call[.!?]?$/i.test(text)) return hangUp();
      const goesOn = input.kind === "transcript" && input.goesOn === true;
      if (text) (isOver ? hearOver : hear)(text, goesOn);
      if (!hearing) {
        isOver = false;
        voice.resume();
        takeHeld();
      }
      watch();
      show();
    },
    mute(value: boolean) {
      muted = value;
      if (!muted || !hearing) return;
      hearing = 0;
      isOver = false;
      voice.resume();
      takeHeld();
      show();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      voice.cut();
    },
  };
}
