import { flag, number, object } from "../lib/parse";
import { openDocument, type DocumentStorage, type StorageTrouble } from "../lib/storage";
import { createStore } from "../lib/store";
import type { Memory, MemoryService, NewMemory } from "./memories/types";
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
const KEPT = "Memory already has an answer to that, so I kept it. You can delete it there and tell me the new one.";
const THANKS = "Thank you. Your answers are in Memory, where you can delete any of them. What can I help you with?";
const SKIPPED = "No problem. You can tell me about yourself at any time, or add facts in Memory. What can I help you with?";

interface Progress {
  readonly settled: number;
  readonly remembers: boolean;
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

const isAnswered = ({ fact }: Question, facts: readonly Memory[]) =>
  facts.some(({ category, subject }) => category === fact.category && subject === fact.subject);

export interface InterviewOptions {
  readonly storage: () => DocumentStorage;
  readonly memory: MemoryService;
  readonly onSaid: (text: string) => void;
  readonly onTrouble: (trouble: StorageTrouble) => void;
}

export function createInterview({ storage, memory, onSaid, onTrouble }: InterviewOptions) {
  const progress = openDocument<Progress>({
    storage, key: "interview", version: 1, parse: object<Progress>({ settled: number, remembers: flag }, {}), onTrouble,
  });
  const store = createStore<Interview>(IDLE);
  let remembers = false;
  let said = 0;

  const line = (from: "bot" | "user", md: string): Item => ({ id: `${LINE}${said++}`, kind: "text", from, md });

  /** Another tab can be further along, and an interview never goes back. */
  function note(position: number) {
    const known = progress.read();
    const settled = Math.max(position, known?.settled ?? 0);
    remembers ||= known?.remembers ?? false;
    progress.write({ settled, remembers });
    return settled;
  }

  function goTo(position: number, lines: readonly Item[]) {
    const settled = note(position);
    const next = QUESTIONS[settled];
    const text = next?.ask ?? (remembers ? THANKS : SKIPPED);
    store.set({ question: next ? settled : null, items: [...store.get().items, ...lines, line("bot", text)], saving: false });
    onSaid(text);
  }

  const isAsking = () => store.get().question !== null;
  const cutOffAt = () => {
    const known = progress.read();
    return isAsking() || !known || !QUESTIONS[known.settled] ? null : known.settled;
  };

  return {
    ...store,
    /** Greets the user of a new Orbit. An interview that began before is left to `resume`. */
    start() {
      if (!isAsking() && !progress.read()) goTo(0, [line("bot", GREETING)]);
    },
    /** Goes on with an interview that was cut off. Orbit can close after an answer is saved and before that is noted, so the memory decides what is still open. */
    async resume() {
      if (cutOffAt() === null) return;
      const facts = await memory.listMemories("").catch((): readonly Memory[] => []);
      const from = cutOffAt();
      if (from === null) return;
      const open = QUESTIONS.findIndex((question, at) => at >= from && !isAnswered(question, facts));
      const settled = open < 0 ? QUESTIONS.length : open;
      remembers ||= settled > from;
      goTo(settled, QUESTIONS[settled] ? [line("bot", settled > 0 ? RETURNING : GREETING)] : []);
    },
    /** Saves the answer, unless the memory got one in the meantime, such as from an Orbit that closed while it was saving. */
    async answer(text: string): Promise<boolean> {
      const { question, saving } = store.get();
      const asked = question === null ? undefined : QUESTIONS[question];
      const answer = text.trim();
      if (question === null || !asked || saving || !answer) return false;
      store.set({ saving: true });
      let isKept: boolean;
      try {
        isKept = isAnswered(asked, await memory.listMemories(""));
        if (!isKept) await memory.addMemory({ ...asked.fact, text: answer });
      } catch (error) {
        store.set({ saving: false });
        throw error;
      }
      remembers = true;
      if (isAsking()) goTo(question + 1, [line("user", answer), ...(isKept ? [line("bot", KEPT)] : [])]);
      return true;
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
      if (!isAsking() && cutOffAt() === null) return;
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
