import { flag, list, object, oneOf, text } from "../lib/parse";
import { openDocument, type DocumentStorage, type StorageTrouble } from "../lib/storage";
import { createStore } from "../lib/store";
import type { MemoryService } from "./memories/types";
import { COLORS, SHAPES, type Color, type Shape } from "./types";

/** What the user says in setup about themselves and their Bot. All of it is optional. */
export interface Introduction {
  readonly name?: string | undefined;
  readonly botName?: string | undefined;
  readonly shape?: Shape | undefined;
  readonly color?: Color | undefined;
  readonly topics?: readonly string[] | undefined;
  /** The user went on from these questions, so an empty answer is a choice and nobody asks again. */
  readonly passed?: boolean | undefined;
  /** Setup is closed. `name` and `botName` stay here only until they are saved where they belong. */
  readonly given?: boolean | undefined;
}

const parse = object<Introduction>({}, {
  name: text, botName: text, shape: oneOf(SHAPES), color: oneOf(COLORS), topics: list(text), passed: flag, given: flag,
});

/** Both answers go on one line. An answer of only spaces is no answer. */
export const wordsOf = (answer = "") => answer.replace(/\s+/g, " ").trim();

interface IntroductionOptions {
  readonly storage: () => DocumentStorage;
  readonly memory: Pick<MemoryService, "addMemory">;
  readonly nameBot: (name: string) => Promise<void>;
  /** An answer that only waits for agentd is kept for later. Any other failure is told to the user once. */
  readonly isWaiting: (error: unknown) => boolean;
  readonly onRefused: (error: unknown) => void;
  readonly onTrouble: (trouble: StorageTrouble) => void;
}

/** Setup can be closed before agentd has started, so the answers stay on disk until agentd has them. */
export function createIntroduction({ storage, memory, nameBot, isWaiting, onRefused, onTrouble }: IntroductionOptions) {
  const saved = openDocument<Introduction>({ storage, key: "introduction", version: 1, parse, onTrouble });
  const store = createStore<Introduction>(saved.read() ?? {});
  let settling = false;

  function write(change: Introduction) {
    store.set(change);
    saved.write(store.get());
  }

  async function hand(answer: "name" | "botName", save: (words: string) => Promise<unknown>) {
    const words = wordsOf(store.get()[answer]);
    try {
      if (words) await save(words);
    } catch (error) {
      if (isWaiting(error)) return;
      onRefused(error);
    }
    write({ [answer]: undefined });
  }

  return {
    ...store,
    write,
    /** Saving the same name twice changes nothing, so a crash halfway needs no other care. */
    async settle() {
      if (!store.get().given || settling) return;
      settling = true;
      await hand("name", (name) => memory.addMemory({ category: "user_profile", subject: "Name", text: name }));
      await hand("botName", nameBot);
      settling = false;
    },
  };
}
