import { createStore } from "../../lib/store";
import { NO_TRACE } from "./trace";
import type { Memory, MemoryService, NewMemory, Trace } from "./types";

interface Memories {
  /** Null until agentd has answered once. */
  readonly found: readonly Memory[] | null;
  readonly query: string;
  readonly trace: Trace;
  readonly trouble: string | null;
}

type Fact = Pick<Memory, "text">;

export interface Outcome<T extends Fact> {
  readonly done: number;
  readonly failed: readonly { readonly fact: T; readonly trouble: string }[];
}

export const factCount = (count: number) => `${count} fact${count === 1 ? "" : "s"}`;

const NAMED_FAILURES = 3;

/** Null when every fact went through, so there is nothing to keep on screen. */
export function troubleIn({ done, failed }: Outcome<Fact>, verb: string): string | null {
  if (!failed.length) return null;
  const named = failed.slice(0, NAMED_FAILURES).map(({ fact, trouble }) => `"${fact.text}": ${trouble}`);
  const more = failed.length > NAMED_FAILURES ? [`${failed.length - NAMED_FAILURES} more`] : [];
  return `${verb} ${done} of ${factCount(done + failed.length)}. Not ${verb.toLowerCase()}: ${[...named, ...more].join("; ")}`;
}

export const doneIn = ({ done }: Outcome<Fact>, verb: string) => `${verb} ${factCount(done)}`;

export function createMemories(service: MemoryService, troubleOf: (error: unknown) => string) {
  const store = createStore<Memories>({ found: null, query: "", trace: NO_TRACE, trouble: null });
  let latest = 0;

  /** A slow answer to an earlier search must not replace the answer to a later one. */
  async function search(query: string) {
    const request = ++latest;
    store.set({ query });
    try {
      const [found, trace] = await Promise.all([service.listMemories(query.trim()), service.traceMemories().catch(() => null)]);
      if (request === latest) store.set({ found, trace: trace ?? NO_TRACE, trouble: null });
    } catch (error) {
      if (request === latest) store.set({ trouble: troubleOf(error) });
    }
  }

  const refresh = () => search(store.get().query);

  /** One request at a time, so an import of up to 1000 facts does not flood agentd. A refused fact does not stop the rest. */
  async function each<T extends Fact>(facts: readonly T[], run: (fact: T) => Promise<unknown>): Promise<Outcome<T>> {
    const failed: { fact: T; trouble: string }[] = [];
    for (const fact of facts) {
      try {
        await run(fact);
      } catch (error) {
        failed.push({ fact, trouble: troubleOf(error) });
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
    async makePrivate(memoryId: number) {
      await service.makeMemoryPrivate(memoryId);
      await refresh();
    },
    addMany: (facts: readonly NewMemory[]) => each(facts, (fact) => service.addMemory(fact, true)),
    removeMany: (doomed: readonly Memory[]) => each(doomed, ({ id }) => service.deleteMemory(id)),
  };
}
