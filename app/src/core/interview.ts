import { flag, list, number, object } from "../lib/parse";
import { openDocument, type DocumentStorage } from "../lib/storage";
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

interface Progress {
  readonly settled: number;
  readonly remembers: boolean;
  /** While an answer is being saved: the facts about the same subject from before it. Any other one is from a save that was cut off. */
  readonly before?: readonly number[];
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
    storage, key: "interview", version: 1, parse: object<Progress>({ settled: number, remembers: flag }, { before: list(number) }), onTrouble() {},
  });
  const store = createStore<Interview>(IDLE);
  let remembers = false;
  let said = 0;

  const line = (from: "bot" | "user", md: string): Item => ({ id: `${LINE}${said++}`, kind: "text", from, md });

  function goTo(settled: number, lines: readonly Item[]) {
    const next = QUESTIONS[settled];
    const text = next?.ask ?? (remembers ? THANKS : SKIPPED);
    const known = progress.read();
    progress.write({ settled, remembers, ...(known?.settled === settled && known.before && { before: known.before }) });
    store.set({ question: next ? settled : null, items: [...store.get().items, ...lines, line("bot", text)], saving: false });
    onSaid(text);
  }

  async function remember(settled: number, fact: NewMemory) {
    const saved = (await memory.listMemories(""))
      .filter(({ category, subject }) => category === fact.category && subject === fact.subject)
      .map(({ id }) => id);
    const before = progress.read()?.before;
    if (before) for (const id of saved.filter((each) => !before.includes(each))) await memory.deleteMemory(id);
    else progress.write({ settled, remembers, before: saved });
    await memory.addMemory(fact);
  }

  return {
    ...store,
    begin(isNew: boolean) {
      const known = progress.read();
      if (store.get().question !== null || (known ? !QUESTIONS[known.settled] : !isNew)) return;
      remembers = known?.remembers ?? false;
      goTo(known?.settled ?? 0, [line("bot", known?.settled ? RETURNING : GREETING)]);
    },
    async answer(text: string): Promise<boolean> {
      const { question, saving } = store.get();
      const asked = question === null ? undefined : QUESTIONS[question];
      const answer = text.trim();
      if (question === null || !asked || saving || !answer) return false;
      store.set({ saving: true });
      try {
        await remember(question, { ...asked.fact, text: answer });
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
