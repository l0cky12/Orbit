import { createStore } from "../../lib/store";
import type { Memory, MemoryService, NewMemory } from "./types";

interface Memories {
  /** Null until agentd has answered once. */
  readonly found: readonly Memory[] | null;
  readonly query: string;
  readonly trouble: string | null;
}

export interface Outcome {
  readonly done: number;
  readonly failed: readonly { readonly text: string; readonly trouble: string }[];
}

const plural = (count: number) => `${count} fact${count === 1 ? "" : "s"}`;

/** Null when every fact went through, so there is nothing to keep on screen. */
export function troubleIn({ done, failed }: Outcome, verb: string): string | null {
  if (!failed.length) return null;
  const why = failed.map(({ text, trouble }) => `"${text}": ${trouble}`).join("; ");
  return `${verb} ${done} of ${plural(done + failed.length)}. Not ${verb.toLowerCase()}: ${why}`;
}

export const doneIn = ({ done }: Outcome, verb: string) => `${verb} ${plural(done)}`;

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

  /** One fact at a time, so one refused fact does not stop the rest. */
  async function each<T extends { readonly text: string }>(facts: readonly T[], run: (fact: T) => Promise<unknown>): Promise<Outcome> {
    const failed: { text: string; trouble: string }[] = [];
    for (const fact of facts) {
      try {
        await run(fact);
      } catch (error) {
        failed.push({ text: fact.text, trouble: troubleOf(error) });
      }
    }
    await refresh();
    return { done: facts.length - failed.length, failed };
  }

  return {
    ...store,
    search,
    everything: () => service.listMemories(""),
    async add(memory: NewMemory) {
      await service.addMemory(memory);
      await refresh();
    },
    async remove(memoryId: number) {
      await service.deleteMemory(memoryId);
      await refresh();
    },
    addMany: (facts: readonly NewMemory[]) => each(facts, (fact) => service.addMemory(fact)),
    removeMany: (doomed: readonly Memory[]) => each(doomed, ({ id }) => service.deleteMemory(id)),
  };
}
