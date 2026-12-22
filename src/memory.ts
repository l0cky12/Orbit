import type { Db } from './db.js';
import { estimateTokens } from './provider.js';
import type { Secrets } from './secrets.js';

export type Memory = { id: number; text: string; createdAt: string };

export class MemoryStore {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #tokenBudget: number;

  constructor(db: Db, secrets: Secrets, tokenBudget: number) {
    this.#db = db;
    this.#secrets = secrets;
    this.#tokenBudget = tokenBudget;
  }

  list(after = 0): Memory[] {
    const stored = this.#db.prepare<[number], Memory>('SELECT id, text, created_at AS createdAt FROM memories WHERE id > ? ORDER BY id').all(after);
    return this.#secrets.redactDeep(stored);
  }

  add(text: string, sessionId: string, callId: string): void {
    const used = estimateTokens(renderMemories([...this.list(), { id: 0, text, createdAt: '' }]));
    if (used > this.#tokenBudget) throw new Error(`memory is full: this fact would take it to ${used} of ${this.#tokenBudget} estimated tokens. Ask the user to delete old memories.`);
    this.#db.prepare('INSERT INTO memories (text, session_id, call_id, created_at) VALUES (?, ?, ?, ?)').run(text, sessionId, callId, new Date().toISOString());
  }

  remove(id: number): boolean {
    return this.#db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes > 0;
  }
}

export const renderMemories = (memories: Memory[]) => memories.map((memory) => `- ${memory.text.replace(/\s+/g, ' ').trim()}`).join('\n');
