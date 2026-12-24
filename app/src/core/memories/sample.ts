import type { Memory, MemoryService } from "./types";

const UPDATED = "2026-07-01T09:00:00.000Z";

export const sampleMemories: readonly Memory[] = [
  { id: 1, text: "Prefers short answers with the result first", category: "behavior", subject: null, updatedAt: UPDATED },
  { id: 2, text: "Works in the Europe/Berlin time zone", category: "user_profile", subject: null, updatedAt: UPDATED },
  { id: 3, text: "The beta opens in September", category: "workstream", subject: "Sample app", updatedAt: UPDATED },
];

const folded = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const keyOf = ({ text, subject }: { text: string; subject?: string | null }) => JSON.stringify([folded(text), folded(subject ?? "")]);

/** The browser preview has no agentd, so its facts last until the page is reloaded. */
export function createSampleMemories(first: readonly Memory[]): MemoryService {
  let memories = first;
  let lastId = memories.length;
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
      memories = [memory, ...memories.filter((each) => each !== same)];
      return memory;
    },
    async deleteMemory(memoryId) {
      memories = memories.filter(({ id }) => id !== memoryId);
    },
  };
}
