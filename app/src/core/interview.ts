import { flag, number, object, text } from "../lib/parse";
import { openDocument, type DocumentStorage, type StorageTrouble } from "../lib/storage";
import { createStore } from "../lib/store";
import type { MemoryService, NewMemory } from "./memories/types";
import type { Item } from "./types";

interface Question {
  readonly ask: string;
  readonly fact: Omit<NewMemory, "text">;
}

export const QUESTIONS: readonly Question[] = [
  { ask: "What's your name?", fact: { category: "user_profile", subject: "Name" } },
  { ask: "What would you like to be called?", fact: { category: "user_profile", subject: "Wants to be called" } },
  {
    ask: "How would you like Orbit to work with you? For example: keep answers short, or ask before a big step.",
    fact: { category: "behavior", subject: "Working with the user" },
  },
  { ask: "Is there anything else I should know about you?", fact: { category: "user_profile", subject: "Good to know" } },
];

const GREETING = "Hi, I'm your Chief of Staff. I have four short questions, so that every Bot knows who it works for. Skip any you like.";
const RETURNING = "Welcome back. Let's go on where we stopped.";
const THANKS = "Thank you. Your answers are in Memory, where you can delete any of them. What can I help you with?";
const SKIPPED = "No problem. You can tell me about yourself at any time, or add facts in Memory. What can I help you with?";

/** `pending` is an answer on its way to the memory. Whoever finds one sends the same text again, which the memory keeps once. */
interface Progress {
  readonly settled: number;
  readonly remembers: boolean;
  readonly ended: boolean;
  readonly pending?: string;
}

interface Interview {
  readonly question: number | null;
  readonly items: readonly Item[];
  readonly saving: boolean;
}

const LINE = "interview-";
/** A line of the interview is not a message in the core, so nobody can react or reply to it. */
export const isInterviewLine = ({ id }: Item) => id.startsWith(LINE);

const IDLE: Interview = { question: null, items: [], saving: false };

export interface InterviewOptions {
  readonly storage: () => DocumentStorage;
  /** Whether the progress reached the disk. */
  readonly written: () => Promise<boolean>;
  readonly memory: MemoryService;
  readonly onSaid: (text: string) => void;
  readonly onSaving: (answer: string) => void;
  readonly onRefused: (answer: string, error: unknown) => void;
  readonly onTrouble: (trouble: StorageTrouble) => void;
}

export function createInterview({ storage, written, memory, onSaid, onSaving, onRefused, onTrouble }: InterviewOptions) {
  const progress = openDocument<Progress>({
    storage, key: "interview", version: 1, parse: object<Progress>({ settled: number, remembers: flag, ended: flag }, { pending: text }), onTrouble,
  });
  const store = createStore<Interview>(IDLE);
  let remembers = false;
  let ended = false;
  let said = 0;

  const lastWords = () => (remembers ? THANKS : SKIPPED);
  const line = (from: "bot" | "user", md: string): Item => ({ id: `${LINE}${said++}`, kind: "text", from, md });

  function known() {
    const noted = progress.read();
    remembers ||= noted?.remembers ?? false;
    ended ||= noted?.ended ?? false;
    return noted;
  }

  /** Another tab can be further along. An interview never goes back, and an answer that the other tab is saving stays noted. */
  function advanceTo(position: number) {
    const noted = known();
    const next = { ...(noted && noted.settled >= position ? noted : { settled: position }), remembers, ended };
    progress.write(next);
    return next.settled;
  }

  /** An interview that ended in any tab asks nothing more in this one. */
  function goTo(position: number, lines: readonly Item[]) {
    known();
    if (ended) close();
    const settled = ended ? QUESTIONS.length : advanceTo(position);
    const next = QUESTIONS[settled];
    const text = next?.ask ?? lastWords();
    store.set({ question: next ? settled : null, items: [...store.get().items, ...lines, line("bot", text)], saving: false });
    onSaid(text);
  }

  const isAsking = () => store.get().question !== null;
  const cutOff = () => {
    const noted = known();
    return isAsking() || store.get().saving || !noted || !QUESTIONS[noted.settled] ? null : noted;
  };

  /** An answer that is still on its way stays noted until it is saved, and the next launch asks nothing more. */
  function close() {
    ended = true;
    const noted = known();
    if (noted?.pending === undefined) advanceTo(QUESTIONS.length);
    else progress.write({ ...noted, ended });
    store.set({ question: null });
  }

  /**
   * The answer moves from the composer into the progress before it leaves for the memory, so it is never in both and never lost.
   * It waits for the disk. A memory that is ahead of the disk would make the next launch ask again and save a second answer.
   * An interview that ended still saves the answer, but says nothing more.
   */
  async function save(question: number, answer: string) {
    const fact = QUESTIONS[question]?.fact;
    if (!fact) return;
    const shown = line("user", answer);
    const noted = progress.write({ settled: question, remembers, ended, pending: answer });
    store.set({ items: ended ? store.get().items : [...store.get().items, shown], saving: true });
    onSaving(answer);
    try {
      if (!noted || !(await written())) throw new Error("Orbit could not save your answer on this computer");
      await memory.addMemory({ ...fact, text: answer });
    } catch (error) {
      if (known()?.settled === question) progress.write({ settled: question, remembers, ended });
      store.set({ items: store.get().items.filter((item) => item !== shown), saving: false });
      if (ended) close();
      onRefused(answer, error);
      return;
    }
    remembers = true;
    advanceTo(question + 1);
    if (isAsking()) return goTo(question + 1, []);
    store.set({ saving: false });
    close();
  }

  /**
   * Another tab can have moved on or ended the interview. Then this answer belongs to no open question and stays in the composer.
   * An answer that is already on its way settles the question, whatever the user does here.
   */
  async function settle(answer?: string) {
    const { question, saving } = store.get();
    if (question === null || saving) return;
    const noted = known();
    if (ended || (noted && noted.settled > question)) return goTo(question, []);
    const settling = (noted?.settled === question ? noted.pending : undefined) ?? answer;
    if (settling === undefined) goTo(question + 1, []);
    else await save(question, settling);
  }

  return {
    ...store,
    /** Greets the user of a new Orbit. An interview that began before is left to `resume`. */
    start() {
      if (!isAsking() && !progress.read()) goTo(0, [line("bot", GREETING)]);
    },
    /** Goes on with an interview that was cut off, and first saves the answer that was on its way. */
    async resume() {
      const noted = cutOff();
      if (!noted) return;
      const { settled, pending } = noted;
      if (!ended) goTo(settled, [line("bot", settled > 0 || pending !== undefined ? RETURNING : GREETING)]);
      if (pending !== undefined) await save(settled, pending);
    },
    async answer(text: string) {
      const answer = text.trim();
      if (answer) await settle(answer);
    },
    skipQuestion() {
      void settle();
    },
    skipAll() {
      if (!isAsking()) return;
      close();
      const text = lastWords();
      store.set({ items: [...store.get().items, line("bot", text)] });
      onSaid(text);
    },
    /** Stops asking without a word, because the conversation went on without the interview. */
    end() {
      if (isAsking() || cutOff()) close();
    },
    clear() {
      const { question, saving } = store.get();
      if (saving) return;
      store.set({ items: [] });
      if (question !== null) goTo(question, []);
    },
  };
}
