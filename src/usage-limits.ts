import type { Db } from './db.js';
import type { Selection } from './selection.js';
import type { UsageHistory } from './usage.js';

export type LimitKind = 'bot' | 'routine';
export type UsageLimit = { kind: LimitKind; id: string; tokens: number };
type IsFree = (selection: Selection) => boolean;
type Totals = { start: string; through: number; used: Map<string, number> };

const keyOf = (kind: LimitKind, id: string) => `${kind}:${id}`;

/** Monday at midnight on this computer, the same week as in Settings, Usage. */
export function usageWeekOf(now: Date): { start: string; end: string } {
  const monday = now.getDate() - ((now.getDay() + 6) % 7);
  const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), monday + offset).toISOString();
  return { start: day(0), end: day(7) };
}

/** Weekly token limits. A call to a model on this computer is free, so it never counts. */
export class UsageLimits {
  readonly #db: Db;
  readonly #usage: UsageHistory;
  readonly #isFree: IsFree;
  readonly #now: () => Date;
  #totals: Totals | undefined;

  constructor(db: Db, usage: UsageHistory, isFree: IsFree, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#usage = usage;
    this.#isFree = isFree;
    this.#now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS usage_limits (
        kind TEXT NOT NULL CHECK (kind IN ('bot', 'routine')),
        id TEXT NOT NULL,
        tokens INTEGER NOT NULL CHECK (tokens > 0),
        PRIMARY KEY (kind, id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS usage_limit_model (only_row INTEGER PRIMARY KEY CHECK (only_row = 1), model TEXT NOT NULL) STRICT;
    `);
  }

  /** The Ollama model that goes on after a limit. Null stops the turn instead. */
  get model(): string | null {
    return this.#db.prepare<[], string>('SELECT model FROM usage_limit_model').pluck().get() ?? null;
  }

  set model(model: string | null) {
    if (model === null) this.#db.prepare('DELETE FROM usage_limit_model').run();
    else this.#db.prepare('INSERT INTO usage_limit_model VALUES (1, ?) ON CONFLICT DO UPDATE SET model = excluded.model').run(model);
  }

  set({ kind, id, tokens }: { kind: LimitKind; id: string; tokens: number | null }): void {
    if (tokens === null) this.#db.prepare('DELETE FROM usage_limits WHERE kind = ? AND id = ?').run(kind, id);
    else this.#db.prepare('INSERT INTO usage_limits VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET tokens = excluded.tokens').run(kind, id, tokens);
  }

  list(): (UsageLimit & { used: number })[] {
    const limits = this.#db.prepare<[], UsageLimit>('SELECT kind, id, tokens FROM usage_limits ORDER BY kind, id').all();
    if (!limits.length) return [];
    const used = this.#used();
    return limits.map((limit) => ({ ...limit, used: used.get(keyOf(limit.kind, limit.id)) ?? 0 }));
  }

  /**
   * The used-up limit that stops the next hosted model call of this session. A worker counts for the Bot and the routine that started it.
   * `unlogged` is what a reply used that is not in the log yet.
   */
  reached(sessionId: string, { bot, unlogged = 0 }: { bot?: string | undefined; unlogged?: number } = {}): UsageLimit | null {
    if (!this.#db.prepare('SELECT 1 FROM usage_limits LIMIT 1').get()) return null;
    const { botId = bot, routineId } = this.#usage.ownerOf(sessionId);
    return this.list().find(({ kind, id, tokens, used }) => used + unlogged >= tokens && id === (kind === 'bot' ? botId : routineId)) ?? null;
  }

  /** The log only grows, so each look adds the calls since the last one. */
  #used(): Map<string, number> {
    const week = usageWeekOf(this.#now());
    const kept = this.#totals?.start === week.start ? this.#totals : undefined;
    const used = new Map(kept?.used);
    const through = this.#db.prepare<[], number>('SELECT COALESCE(max(seq), 0) FROM events').pluck().get() ?? 0;
    for (const { botId, routineId, provider, model, tokens } of this.#usage.calls(week, kept?.through)) {
      if (tokens === null || (provider !== null && this.#isFree({ provider, ...(model !== null && { model }) }))) continue;
      for (const key of [botId !== null && keyOf('bot', botId), routineId !== null && keyOf('routine', routineId)]) {
        if (key) used.set(key, (used.get(key) ?? 0) + tokens);
      }
    }
    // Rows of an open transaction can still be rolled back, so nothing is kept from it.
    if (!this.#db.inTransaction) this.#totals = { start: week.start, through, used };
    return used;
  }
}

const count = (tokens: number) => tokens.toLocaleString('en-US');
export const describeLimit = ({ kind, tokens }: Pick<UsageLimit, 'kind' | 'tokens'>) => `This ${kind === 'bot' ? 'Bot' : 'routine'} reached its weekly limit of ${count(tokens)} tokens`;
