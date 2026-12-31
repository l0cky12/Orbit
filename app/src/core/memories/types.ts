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
  readonly scope: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** An older agentd sends none of these. */
  readonly applies?: string;
  readonly kind?: "said" | "guess" | "web" | "file" | "message";
  readonly official?: boolean;
  readonly saidAt?: string;
  readonly endsOn?: string;
  readonly recheckOn?: string;
  readonly disagreesWith?: number;
}

/** A fact that another one replaced, or whose time is over. */
export interface OldMemory extends Memory {
  readonly replacedBy?: number;
  readonly replacedAt?: string;
}

export interface MemorySource {
  readonly memoryId: number;
  readonly savedBy: string | null;
  readonly createdAt: string;
  readonly kind?: Memory["kind"];
  readonly saidAt?: string;
  readonly passage?: string;
  readonly place?: string;
  readonly typed?: boolean;
  readonly from?: "routine" | "event";
  /** Missing when the chat is gone. */
  readonly open?: { readonly kind: "chat"; readonly botId: string; readonly itemId: string } | { readonly kind: "room"; readonly roomId: string };
}

export interface Trace {
  readonly sources: readonly MemorySource[];
  readonly history: readonly OldMemory[];
}

export interface NewMemory {
  readonly text: string;
  readonly category: MemoryCategory;
  readonly subject?: string;
}

export interface MemoryService {
  listMemories(query: string): Promise<readonly Memory[]>;
  addMemory(memory: NewMemory, isImport?: boolean): Promise<Memory>;
  deleteMemory(memoryId: number): Promise<void>;
  /** Null from an agentd that keeps no sources. */
  traceMemories(): Promise<Trace | null>;
  makeMemoryPrivate(memoryId: number): Promise<void>;
}
