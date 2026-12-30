import { z } from 'zod';
import type { Db } from '../db.js';
import type { AgentEvent } from '../events.js';
import type { Agent } from '../multi-agent/roster.js';
import type { Secrets } from '../secrets.js';
import { isShown, sentence, Shown, type Change, type DesktopChange } from './change.js';

const APPLIED_WITHIN_MS = 6_000;
const KEPT = 500;

const TABLES = `
CREATE TABLE IF NOT EXISTS app_setting_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  change TEXT NOT NULL,
  problem TEXT,
  is_done INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS waiting_setting_changes ON app_setting_changes (seq) WHERE is_done = 0;
CREATE TABLE IF NOT EXISTS app_settings_shown (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), shown TEXT NOT NULL) STRICT;
`;

export const Sync = z.strictObject({
  shown: Shown,
  done: z.array(z.strictObject({ id: z.string().min(1).max(500), problem: z.string().max(200).nullable() })).max(100),
});

type Bots = { list(): Agent[]; resolve(wanted: string): Agent; ofSession(sessionId: string): Agent | null };
type Call = { sessionId: string; callId: string; signal: AbortSignal };

/**
 * The desktop owns these settings and writes its whole file at once, so a change from a Bot waits here until the desktop
 * says that it saved it. The desktop keeps the id of each change that it applied, so a repeated delivery changes nothing.
 */
export class AppSettings {
  readonly #db: Db;
  readonly #bots: Bots;
  readonly #secrets: Pick<Secrets, 'mentionedIn' | 'redact'>;
  readonly #eventsOf: (sessionId: string) => AgentEvent[];
  readonly #waitMs: number;
  readonly #waiting = new Map<string, () => void>();

  constructor(deps: { db: Db; bots: Bots; secrets: Pick<Secrets, 'mentionedIn' | 'redact'>; eventsOf: (sessionId: string) => AgentEvent[]; waitMs?: number }) {
    this.#db = deps.db;
    this.#bots = deps.bots;
    this.#secrets = deps.secrets;
    this.#eventsOf = deps.eventsOf;
    this.#waitMs = deps.waitMs ?? APPLIED_WITHIN_MS;
    this.#db.exec(TABLES);
  }

  shown(): Shown | null {
    const row = this.#db.prepare<[], { shown: string }>('SELECT shown FROM app_settings_shown').get();
    return row ? Shown.parse(JSON.parse(row.shown)) : null;
  }

  /** Throws when the change names no Bot, or holds a saved secret. */
  describe(change: Change, self: string | null): string {
    return sentence(this.#resolved(change, self), this.shown(), this.#nameOf);
  }

  read(sessionId: string): string {
    return JSON.stringify({
      you: this.#bots.ofSession(sessionId)?.id ?? null,
      bots: this.#bots.list().map(({ id, name }) => ({ id, name })),
      settings: this.shown() ?? 'unknown until the Skydocked desktop app opens',
    });
  }

  async request(change: Change, { sessionId, callId, signal }: Call): Promise<string> {
    this.#requireUser(sessionId);
    const resolved = this.#resolved(change, this.#bots.ofSession(sessionId)?.id ?? null);
    const before = this.shown();
    const text = sentence(resolved, before, this.#nameOf);
    const id = `${sessionId}:${callId}`;
    this.#db.prepare('INSERT OR IGNORE INTO app_setting_changes (id, change) VALUES (?, ?)').run(id, JSON.stringify(resolved));
    await this.#settled(id, signal);
    const row = this.#db.prepare<[string], { is_done: number; problem: string | null }>('SELECT is_done, problem FROM app_setting_changes WHERE id = ?').get(id);
    if (!row?.is_done) return `Saved, but not visible yet: ${text}. The Skydocked desktop app applies it when it is open. Tell the user that.`;
    if (row.problem !== null) throw new Error(`the desktop app did not change it: ${row.problem}`);
    const now = this.shown();
    if (!now || !isShown(resolved, now, this.#nameOf)) throw new Error('the desktop app reported another value after the change. Read the settings again.');
    return `Changed ${text}. The user can undo it in the app.`;
  }

  hasWaiting(): boolean {
    return !!this.#db.prepare('SELECT 1 FROM app_setting_changes WHERE is_done = 0 LIMIT 1').get();
  }

  sync({ shown, done }: z.infer<typeof Sync>): DesktopChange[] {
    this.#db.transaction(() => {
      this.#db.prepare('INSERT OR REPLACE INTO app_settings_shown VALUES (1, ?)').run(this.#secrets.redact(JSON.stringify(shown)));
      const finish = this.#db.prepare('UPDATE app_setting_changes SET is_done = 1, problem = ? WHERE id = ? AND is_done = 0');
      for (const { id, problem } of done) finish.run(problem, id);
      this.#db.prepare('DELETE FROM app_setting_changes WHERE is_done = 1 AND seq <= (SELECT max(seq) FROM app_setting_changes) - ?').run(KEPT);
    })();
    for (const { id } of done) this.#waiting.get(id)?.();
    return this.#db
      .prepare<[], { id: string; change: string }>('SELECT id, change FROM app_setting_changes WHERE is_done = 0 ORDER BY seq LIMIT 100')
      .all()
      .map(({ id, change }) => ({ ...(JSON.parse(change) as Omit<DesktopChange, 'id'>), id }));
  }

  /** A web page, a mail, another Bot or a schedule can start a turn too, and none of them may change a setting. */
  #requireUser(sessionId: string): void {
    if (!this.#bots.ofSession(sessionId)) throw new Error('only a Bot can change a setting, in its own chat');
    const turn = this.#eventsOf(sessionId).findLast((event) => event.kind === 'turn_started');
    if (!turn || turn.from || !turn.userStarted) throw new Error('only a message from the user can change a setting. Tell the user what you would change.');
  }

  #resolved(change: Change, self: string | null): Omit<DesktopChange, 'id'> {
    if (this.#secrets.mentionedIn(change).length > 0) throw new Error('a setting cannot hold a secret');
    if (!('bot' in change) && !['primary_bot', 'bot_pinned', 'bot_name'].includes(change.setting)) return change as Omit<DesktopChange, 'id'>;
    const wanted = 'bot' in change ? change.bot : undefined;
    const bot = wanted === undefined ? self : this.#bots.resolve(wanted).id;
    if (bot === null) throw new Error('say which Bot. read_settings lists them');
    return { ...change, bot };
  }

  #nameOf = (id: string): string => this.#bots.list().find((bot) => bot.id === id)?.name ?? id;

  #settled(id: string, signal: AbortSignal): Promise<void> {
    if (!this.#db.prepare('SELECT 1 FROM app_setting_changes WHERE id = ? AND is_done = 0').get(id)) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.#waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(finish, this.#waitMs);
      signal.addEventListener('abort', finish);
      this.#waiting.set(id, finish);
    });
  }
}
