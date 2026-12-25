import { nowhere, type SavedDocument } from "../../lib/storage";
import { createStore } from "../../lib/store";
import { withWords } from "./dictionary";

export interface SharedWordService {
  listDictionary(): Promise<readonly string[]>;
  addDictionaryWords(words: readonly string[]): Promise<readonly string[]>;
  removeDictionaryWord(word: string): Promise<void>;
}

export function createSampleWords(first: readonly string[], saved: SavedDocument<readonly string[]> = nowhere): SharedWordService {
  let latest = first;
  const read = () => (latest = saved.read() ?? latest);
  const change = (next: readonly string[]) => {
    if (!saved.write(next)) throw new Error("This browser did not save the change to the dictionary.");
    return (latest = next);
  };
  return {
    listDictionary: async () => read(),
    addDictionaryWords: async (words) => change(withWords(read(), words)),
    removeDictionaryWord: async (word) => void change(read().filter((each) => each !== word)),
  };
}

interface SharedWords {
  readonly words: readonly string[];
  readonly trouble: string | null;
}

export function createSharedWords(service: SharedWordService, troubleOf: (error: unknown) => string) {
  const store = createStore<SharedWords>({ words: [], trouble: null });
  let latest = 0;
  let newest = Promise.resolve();

  async function read(request: number): Promise<void> {
    try {
      const words = await service.listDictionary();
      if (request === latest) store.set({ words, trouble: null });
    } catch (error) {
      if (request === latest) store.set({ trouble: troubleOf(error) });
    }
    if (request !== latest) return newest;
  }
  const load = () => (newest = read(++latest));

  return {
    ...store,
    load,
    async add(words: readonly string[]) {
      await service.addDictionaryWords(words);
      await load();
    },
    async remove(word: string) {
      await service.removeDictionaryWord(word);
      await load();
    },
  };
}
