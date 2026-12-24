import { list, number, object, oneOf, text } from "../../lib/parse";
import { nowhere, type SavedDocument } from "../../lib/storage";
import { MEMORY_CATEGORIES, type Memory, type MemoryService } from "./types";

const UPDATED = "2026-07-01T09:00:00.000Z";

export const sampleMemories: readonly Memory[] = [
  { id: 1, text: "Prefers short answers with the result first", category: "behavior", subject: null, updatedAt: UPDATED },
  { id: 2, text: "Works in the Europe/Berlin time zone", category: "user_profile", subject: null, updatedAt: UPDATED },
  { id: 3, text: "The beta opens in September", category: "workstream", subject: "Sample app", updatedAt: UPDATED },
];

export const parseMemories = list(object<Memory>({
  id: number, text, category: oneOf(MEMORY_CATEGORIES), subject: (input, path) => (input === null ? null : text(input, path)), updatedAt: text,
}, {}));

const folded = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const keyOf = ({ text, subject }: { text: string; subject?: string | null }) => JSON.stringify([folded(text), folded(subject ?? "")]);

/** The browser preview has no agentd, so its facts last until the page is reloaded, or as long as the document that it gets. */
export function createSampleMemories(first: readonly Memory[], saved: SavedDocument<readonly Memory[]> = nowhere): MemoryService {
  let memories = saved.read() ?? first;
  let lastId = Math.max(0, ...memories.map(({ id }) => id));
  const change = (next: readonly Memory[]) => {
    memories = next;
    saved.write(next);
  };
  return {
    async listMemories(query) {
      const words = folded(query);
      return memories.filter(({ text, subject }) => {
        const searched = `${text} ${subject ?? ""}`.toLowerCase();
        return words.length === 0 || words.some((word) => searched.includes(word));
      });
    },
    async addMemory(added) {
      const same = memories.find((memory) => keyOf(memory) === keyOf(added));
      const memory: Memory = { subject: null, ...added, id: same?.id ?? ++lastId, updatedAt: new Date().toISOString() };
      change([memory, ...memories.filter((each) => each !== same)]);
      return memory;
    },
    async deleteMemory(memoryId) {
      change(memories.filter(({ id }) => id !== memoryId));
    },
  };
}
