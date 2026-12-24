import { createStore } from "../../lib/store";
import type { Memory, MemoryService, NewMemory } from "./types";

interface Memories {
  /** Null until agentd has answered once. */
  readonly found: readonly Memory[] | null;
  readonly query: string;
  readonly trouble: string | null;
}

export function createMemories(service: MemoryService, troubleOf: (error: unknown) => string) {
  const store = createStore<Memories>({ found: null, query: "", trouble: null });
  let latest = 0;

  /** A slow answer to an earlier search must not replace the answer to a later one. */
  async function search(query: string) {
    const request = ++latest;
    store.set({ query });
    try {
      const found = await service.listMemories(query.trim());
      if (request === latest) store.set({ found, trouble: null });
    } catch (error) {
      if (request === latest) store.set({ trouble: troubleOf(error) });
    }
  }

  const refresh = () => search(store.get().query);

  return {
    ...store,
    search,
    async add(memory: NewMemory) {
      await service.addMemory(memory);
      await refresh();
    },
    async remove(memoryId: number) {
      await service.deleteMemory(memoryId);
      await refresh();
    },
  };
}
