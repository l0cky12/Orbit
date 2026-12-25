import { flag, number, object } from "../lib/parse";
import { openDocument, type DocumentStorage } from "../lib/storage";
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

export interface InterviewOptions {
  readonly storage: () => DocumentStorage;
  readonly memory: MemoryService;
  readonly onSaid: (text: string) => void;
}

export function createInterview({ storage, memory, onSaid }: InterviewOptions) {
  const progress = openDocument<Progress>({
    storage, key: "interview", version: 1, parse: object<Progress>({ settled: number, remembers: flag }, {}), onTrouble() {},
  });
  const store = createStore<Interview>(IDLE);
  let remembers = false;
  let said = 0;

  const line = (from: "bot" | "user", md: string): Item => ({ id: `${LINE}${said++}`, kind: "text", from, md });

  function goTo(settled: number, lines: readonly Item[]) {
    const next = QUESTIONS[settled];
    const text = next?.ask ?? (remembers ? THANKS : SKIPPED);
    progress.write({ settled, remembers });
    store.set({ question: next ? settled : null, items: [...store.get().items, ...lines, line("bot", text)], saving: false });
    onSaid(text);
  }

  const isAsking = () => store.get().question !== null;

  return {
    ...store,
    /** Greets the user of a new Orbit. An interview that began before is left to `resume`. */
    start() {
      if (!isAsking() && !progress.read()) goTo(0, [line("bot", GREETING)]);
    },
    /** Goes on with an interview that was cut off. Orbit can close after an answer is saved and before that is noted, so the memory decides what is still open. */
    async resume() {
      const known = progress.read();
      if (isAsking() || !known || !QUESTIONS[known.settled]) return;
      const facts = await memory.listMemories("").catch((): readonly Memory[] => []);
      if (isAsking()) return;
      const isKnown = ({ fact }: Question) => facts.some(({ category, subject }) => category === fact.category && subject === fact.subject);
      const open = QUESTIONS.findIndex((question, at) => at >= known.settled && !isKnown(question));
      const settled = open < 0 ? QUESTIONS.length : open;
      remembers = known.remembers || settled > known.settled;
      goTo(settled, QUESTIONS[settled] ? [line("bot", settled > 0 ? RETURNING : GREETING)] : []);
    },
    async answer(text: string): Promise<boolean> {
      const { question, saving } = store.get();
      const asked = question === null ? undefined : QUESTIONS[question];
      const answer = text.trim();
      if (question === null || !asked || saving || !answer) return false;
      store.set({ saving: true });
      try {
        await memory.addMemory({ ...asked.fact, text: answer });
      } catch (error) {
        store.set({ saving: false });
        throw error;
      }
      remembers = true;
      goTo(question + 1, [line("user", answer)]);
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
    clear() {
      const { question, saving } = store.get();
      if (saving) return;
      store.set({ items: [] });
      if (question !== null) goTo(question, []);
    },
  };
}
