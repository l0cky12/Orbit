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
  readonly memory: MemoryService;
  readonly onSaid: (text: string) => void;
  readonly onSaving: (answer: string) => void;
  readonly onRefused: (answer: string, error: unknown) => void;
  readonly onTrouble: (trouble: StorageTrouble) => void;
}

export function createInterview({ storage, memory, onSaid, onSaving, onRefused, onTrouble }: InterviewOptions) {
  const progress = openDocument<Progress>({
    storage, key: "interview", version: 1, parse: object<Progress>({ settled: number, remembers: flag }, { pending: text }), onTrouble,
  });
  const store = createStore<Interview>(IDLE);
  let remembers = false;
  let said = 0;

  const line = (from: "bot" | "user", md: string): Item => ({ id: `${LINE}${said++}`, kind: "text", from, md });

  /** Another tab can be further along, and an interview never goes back. */
  function note(position: number, pending?: string) {
    const known = progress.read();
    const settled = Math.max(position, known?.settled ?? 0);
    remembers ||= known?.remembers ?? false;
    progress.write({ settled, remembers, ...(pending !== undefined && { pending }) });
    return settled;
  }

  function goTo(position: number, lines: readonly Item[], pending?: string) {
    const settled = note(position, pending);
    const next = QUESTIONS[settled];
    const text = next?.ask ?? (remembers ? THANKS : SKIPPED);
    store.set({ question: next ? settled : null, items: [...store.get().items, ...lines, line("bot", text)], saving: false });
    onSaid(text);
  }

  const isAsking = () => store.get().question !== null;
  const cutOff = () => {
    const known = progress.read();
    return isAsking() || !known || !QUESTIONS[known.settled] ? null : known;
  };

  /** The answer moves from the composer into the progress before it leaves for the memory, so it is never in both and never lost. */
  async function save(question: number, answer: string) {
    const fact = QUESTIONS[question]?.fact;
    if (!fact) return;
    const shown = line("user", answer);
    note(question, answer);
    store.set({ items: [...store.get().items, shown], saving: true });
    onSaving(answer);
    try {
      await memory.addMemory({ ...fact, text: answer });
    } catch (error) {
      note(question);
      store.set({ items: store.get().items.filter((item) => item !== shown), saving: false });
      onRefused(answer, error);
      return;
    }
    remembers = true;
    if (isAsking()) goTo(question + 1, []);
  }

  return {
    ...store,
    /** Greets the user of a new Orbit. An interview that began before is left to `resume`. */
    start() {
      if (!isAsking() && !progress.read()) goTo(0, [line("bot", GREETING)]);
    },
    /** Goes on with an interview that was cut off, and first saves the answer that was on its way. */
    async resume() {
      const known = cutOff();
      if (!known) return;
      goTo(known.settled, [line("bot", known.settled > 0 || known.pending !== undefined ? RETURNING : GREETING)], known.pending);
      if (known.pending !== undefined) await save(known.settled, known.pending);
    },
    /** Another tab can have moved on, or be saving its own answer. Then this text stays in the composer, because it belongs to no open question. */
    async answer(text: string) {
      const { question, saving } = store.get();
      const answer = text.trim();
      if (question === null || saving || !answer) return;
      const known = progress.read();
      if (known && known.settled > question) goTo(known.settled, [], known.pending);
      else await save(question, (known?.settled === question && known.pending) || answer);
    },
    skipQuestion() {
      const { question, saving } = store.get();
      if (question !== null && !saving) goTo(question + 1, []);
    },
    skipAll() {
      const { question, saving } = store.get();
      if (question !== null && !saving) goTo(QUESTIONS.length, []);
    },
    /** Stops asking without a word, because the conversation went on without the interview. */
    end() {
      if (!isAsking() && !cutOff()) return;
      note(QUESTIONS.length);
      store.set({ question: null, saving: false });
    },
    clear() {
      const { question, saving } = store.get();
      if (saving) return;
      store.set({ items: [] });
      if (question !== null) goTo(question, []);
    },
  };
}
