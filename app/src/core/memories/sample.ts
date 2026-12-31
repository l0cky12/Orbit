import { flag, list, number, object, oneOf, text } from "../../lib/parse";
import { nowhere, type SavedDocument } from "../../lib/storage";
import { MEMORY_CATEGORIES, type Memory, type MemoryService, type MemorySource, type Trace } from "./types";
import type { World } from "../types";

const UPDATED = "2026-07-01T09:00:00.000Z";

export const sampleMemories: readonly Memory[] = [
  { id: 1, text: "Prefers short answers with the result first", category: "behavior", subject: null, scope: null, createdAt: UPDATED, updatedAt: UPDATED },
  { id: 2, text: "Works in the Europe/Berlin time zone", category: "user_profile", subject: null, scope: null, createdAt: UPDATED, updatedAt: UPDATED },
  { id: 3, text: "The beta opens in September", category: "workstream", subject: "Sample app", scope: "pip", createdAt: UPDATED, updatedAt: UPDATED },
];

const SAID_IN = "pip";

/** Points the fact of a sample Bot at a message in its sample chat. The other facts were typed. */
export function sampleTrace(conversations: World["conversations"]): Trace {
  const chat = conversations[SAID_IN];
  const message = chat?.phase === "ready" ? chat.items.find((item) => item.kind === "text" && item.from === "user") : undefined;
  return {
    sources: sampleMemories.map(({ id, scope, createdAt }): MemorySource => ({
      memoryId: id, savedBy: scope, createdAt,
      ...(scope === null ? { typed: true } : { kind: "said", ...(message && { open: { kind: "chat", botId: scope, itemId: message.id } }) }),
    })),
    history: [{ id: 4, text: "The beta opens in August", category: "workstream", subject: "Sample app", scope: SAID_IN, createdAt: UPDATED, updatedAt: UPDATED, replacedBy: 3, replacedAt: UPDATED }],
  };
}

const textOrNull = (input: unknown, path?: string) => (input === null ? null : text(input, path));

export const parseMemories = list(object<Memory>({
  id: number, text, category: oneOf(MEMORY_CATEGORIES), subject: textOrNull, scope: textOrNull, createdAt: text, updatedAt: text,
}, { applies: text, kind: oneOf(["said", "guess", "web", "file", "message"]), official: flag, saidAt: text, endsOn: text, recheckOn: text, disagreesWith: number }));

const folded = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const keyOf = ({ text, subject }: { text: string; subject?: string | null }) => JSON.stringify([folded(text), folded(subject ?? "")]);

/** The browser preview has no agentd, so its facts last until the page is reloaded, or as long as the document that it gets. */
export function createSampleMemories(first: readonly Memory[], saved: SavedDocument<readonly Memory[]> = nowhere, traceOf: () => Trace | null = () => null): MemoryService {
  let latest = first;
  /** Another tab can have changed the document since this one read it. */
  const read = () => (latest = saved.read() ?? latest);
  const change = (next: readonly Memory[]) => {
    if (!saved.write(next)) throw new Error("This browser did not save the change to Memory.");
    latest = next;
  };
  return {
    async listMemories(query) {
      const words = folded(query);
      return read().filter(({ text, subject }) => {
        const searched = `${text} ${subject ?? ""}`.toLowerCase();
        return words.length === 0 || words.some((word) => searched.includes(word));
      });
    },
    async addMemory(added) {
      const memories = read();
      const same = memories.find((memory) => keyOf(memory) === keyOf(added));
      const now = new Date().toISOString();
      const unused = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
      const memory: Memory = { subject: null, scope: null, ...added, id: same?.id ?? unused, createdAt: same?.createdAt ?? now, updatedAt: now };
      change([memory, ...memories.filter((each) => each !== same)]);
      return memory;
    },
    async deleteMemory(memoryId) {
      change(read().filter(({ id }) => id !== memoryId));
    },
    traceMemories: async () => traceOf(),
    async makeMemoryPrivate(memoryId) {
      const owner = traceOf()?.sources.find((source) => source.memoryId === memoryId)?.savedBy;
      if (!owner) throw new Error("No Bot saved this fact, so it cannot belong to one Bot.");
      change(read().map((memory) => (memory.id === memoryId ? { ...memory, scope: owner } : memory)));
    },
  };
}
