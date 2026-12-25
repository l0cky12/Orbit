export const MEMORY_CATEGORIES = ["user_profile", "world", "behavior", "workstream"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const CATEGORY_NAMES: Readonly<Record<MemoryCategory, string>> = {
  user_profile: "About you",
  world: "About the world",
  behavior: "How to work",
  workstream: "Ongoing work",
};

export interface Memory {
  readonly id: number;
  readonly text: string;
  readonly category: MemoryCategory;
  /** The person, project or thing that the fact is about. */
  readonly subject: string | null;
  /** The id of the Bot that saved the fact and alone reads it. Null means every Bot reads it. */
  readonly scope: string | null;
  readonly updatedAt: string;
}

export interface NewMemory {
  readonly text: string;
  readonly category: MemoryCategory;
  readonly subject?: string;
}

export interface MemoryService {
  listMemories(query: string): Promise<readonly Memory[]>;
  addMemory(memory: NewMemory): Promise<Memory>;
  deleteMemory(memoryId: number): Promise<void>;
}
