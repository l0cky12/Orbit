import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from './db.js';
import type { Engine } from './engine.js';
import type { EventLog } from './events.js';
import type { Logger } from './logger.js';
import { describeError } from './log-fields.js';
import type { Secrets } from './secrets.js';
import type { Selection } from './selection.js';

export function addFollowUpTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_follow_up_queues (
      owner TEXT NOT NULL,
      session_id TEXT NOT NULL,
      paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
      PRIMARY KEY (owner, session_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS chat_follow_ups (
      position INTEGER PRIMARY KEY,
      owner TEXT NOT NULL,
      session_id TEXT NOT NULL,
      id TEXT NOT NULL,
      text TEXT,
      selection TEXT,
      UNIQUE (owner, session_id, id),
      FOREIGN KEY (owner, session_id) REFERENCES chat_follow_up_queues (owner, session_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pending_chat_follow_ups ON chat_follow_ups (owner, session_id, position) WHERE text IS NOT NULL;
  `);
}

type Message = { id: string; text: string; selection?: Selection | undefined };
type Pending = { id: string; text: string; selection: string | null };
type ReviewRow = Pending & { sessionId: string; position: string };
type ReviewTarget = Pick<ReviewRow, 'position'> & { revision: string };

export class ChatFollowUps {
  constructor(private readonly db: Db, private readonly owner: string, private readonly secrets: Secrets) {
    this.pauseAll();
  }

  readonly #reviewKey = randomBytes(32);

  #reviewRevision(row: ReviewRow): string {
    return createHmac('sha256', this.#reviewKey)
      .update(JSON.stringify([row.position, row.sessionId, row.id, row.text, row.selection]))
      .digest('hex');
  }

  // Never move a database with pending text. Only this owner's messages can be
  // shown or cancelled by the local desktop.
  moveBlocker(): 'review' | 'unavailable' | null {
    const waiting = this.db.prepare<[string], { mine: number | null }>(`
      SELECT MAX(owner = ?) AS mine FROM chat_follow_ups WHERE text IS NOT NULL
    `).get(this.owner);
    if (waiting?.mine === 1) return 'review';
    return waiting?.mine === 0 ? 'unavailable' : null;
  }

  reviewForMove() {
    const rows = this.db.prepare<[string], ReviewRow>(`
      SELECT session_id AS sessionId, id, text, selection, CAST(position AS TEXT) AS position
      FROM chat_follow_ups WHERE owner = ? AND text IS NOT NULL ORDER BY chat_follow_ups.position
    `).all(this.owner);
    return {
      messages: rows.map((row) => ({
        sessionId: this.secrets.redact(row.sessionId), id: this.secrets.redact(row.id), text: this.secrets.redact(row.text),
        position: row.position, revision: this.#reviewRevision(row),
      })),
    };
  }

  cancelForMove({ position, revision }: ReviewTarget): boolean {
    return this.db.transaction(() => {
      const row = this.db.prepare<[string, string], ReviewRow>(`
        SELECT session_id AS sessionId, id, text, selection, CAST(position AS TEXT) AS position
        FROM chat_follow_ups WHERE owner = ? AND position = ? AND text IS NOT NULL
      `).get(this.owner, position);
      if (!row || this.#reviewRevision(row) !== revision) return false;
      this.cancel(row.sessionId, row.id);
      return true;
    }).immediate();
  }

  view(sessionId: string) {
    const queue = this.db.prepare<[string, string], { paused: number }>(
      'SELECT paused FROM chat_follow_up_queues WHERE owner = ? AND session_id = ?',
    ).get(this.owner, sessionId);
    const rows = this.db.prepare<[string, string], ReviewRow>(`
      SELECT session_id AS sessionId, id, text, selection, CAST(position AS TEXT) AS position
      FROM chat_follow_ups WHERE owner = ? AND session_id = ? AND text IS NOT NULL ORDER BY chat_follow_ups.position
    `).all(this.owner, sessionId);
    const messages = rows.map(row => ({ id: this.secrets.redact(row.id), text: this.secrets.redact(row.text), revision: this.#reviewRevision(row) }));
    return { sessionId, paused: queue?.paused === 1, messages };
  }

  // A second client may still have the old session ID after the desktop drops its mapping.
  // Close all the requested queues together, or leave every chat usable.
  retire(sessionIds: string[], operationId: string | null = null): string | null {
    if (!sessionIds.length) return null;
    return this.db.transaction(() => {
      const ids = JSON.stringify(sessionIds);
      const pending = this.db.prepare<[string, string], { session_id: string }>(`
        SELECT session_id FROM chat_follow_ups
        WHERE owner = ? AND text IS NOT NULL AND session_id IN (SELECT value FROM json_each(?))
        ORDER BY position LIMIT 1
      `).get(this.owner, ids);
      if (pending) return pending.session_id;
      // Roster removal is final. A delayed desktop rollback must not undo it.
      this.db.prepare(`
        INSERT INTO retired_chat_queues (owner, session_id, operation_id)
        SELECT ?, value, ? FROM json_each(?) WHERE true
        ON CONFLICT (owner, session_id) DO UPDATE SET operation_id = NULL WHERE excluded.operation_id IS NULL
      `).run(this.owner, operationId, ids);
      return null;
    }).immediate();
  }

  restore(operationId: string): void {
    this.db.prepare('DELETE FROM retired_chat_queues WHERE owner = ? AND operation_id = ?').run(this.owner, operationId);
  }

  enqueue(sessionId: string, { id, text, selection }: Message): boolean {
    return this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM retired_chat_queues WHERE owner = ? AND session_id = ?').get(this.owner, sessionId)) return false;
      this.db.prepare('INSERT OR IGNORE INTO chat_follow_up_queues VALUES (?, ?, 0)').run(this.owner, sessionId);
      this.db.prepare(`
        INSERT INTO chat_follow_ups (owner, session_id, id, text, selection) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (owner, session_id, id) DO NOTHING
      `).run(this.owner, sessionId, id, this.secrets.redact(text), selection ? JSON.stringify(this.secrets.redactDeep(selection)) : null);
      return true;
    }).immediate();
  }

  edit(sessionId: string, id: string, text: string, revision: string): 'saved' | 'missing' | 'changed' {
    return this.db.transaction(() => {
      const row = this.db.prepare<[string, string, string], ReviewRow>(`
        SELECT session_id AS sessionId, id, text, selection, CAST(position AS TEXT) AS position
        FROM chat_follow_ups WHERE owner = ? AND session_id = ? AND id = ? AND text IS NOT NULL
      `).get(this.owner, sessionId, id);
      if (!row) return 'missing';
      if (this.#reviewRevision(row) !== revision) return 'changed';
      this.db.prepare('UPDATE chat_follow_ups SET text = ? WHERE position = ?').run(this.secrets.redact(text), row.position);
      return 'saved';
    }).immediate();
  }

  cancel(sessionId: string, id: string): void {
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE chat_follow_ups SET text = NULL, selection = NULL WHERE owner = ? AND session_id = ? AND id = ?
      `).run(this.owner, sessionId, id);
      this.db.prepare(`
        UPDATE chat_follow_up_queues SET paused = 0 WHERE owner = ? AND session_id = ? AND paused = 1 AND NOT EXISTS (
          SELECT 1 FROM chat_follow_ups WHERE owner = ? AND session_id = ? AND text IS NOT NULL
        )
      `).run(this.owner, sessionId, this.owner, sessionId);
    }).immediate();
  }

  setPaused(sessionId: string, paused: boolean): void {
    this.db.prepare(`
      UPDATE chat_follow_up_queues SET paused = ? AND EXISTS (
        SELECT 1 FROM chat_follow_ups WHERE owner = ? AND session_id = ? AND text IS NOT NULL
      ) WHERE owner = ? AND session_id = ?
    `).run(Number(paused), this.owner, sessionId, this.owner, sessionId);
  }

  pauseAll(): void {
    this.db.prepare(`
      UPDATE chat_follow_up_queues SET paused = EXISTS (
        SELECT 1 FROM chat_follow_ups WHERE owner = ? AND session_id = chat_follow_up_queues.session_id AND text IS NOT NULL
      ) WHERE owner = ?
    `).run(this.owner, this.owner);
  }

  #next(sessionId: string): Pending | undefined {
    return this.db.prepare<[string, string], Pending>(`
      SELECT id, text, selection FROM chat_follow_ups
      JOIN chat_follow_up_queues USING (owner, session_id)
      WHERE owner = ? AND session_id = ? AND paused = 0 AND text IS NOT NULL ORDER BY position LIMIT 1
    `).get(this.owner, sessionId);
  }

  connect({ engine, log, ready, logger, active }: {
    engine: Engine; log: EventLog; ready(): Promise<void>; logger: Logger; active(): boolean;
  }) {
    let closed = false;
    const canDispatch = (id: string) => !closed && active() && this.#next(id) !== undefined && engine.view(id)?.status === 'idle';
    const dispatch = async (id: string) => {
      if (!canDispatch(id)) return;
      await ready();
      if (closed || !active()) return;
      log.transaction(() => {
        for (let next = this.#next(id); next; next = this.#next(id)) {
          const selection = next.selection === null ? undefined : JSON.parse(next.selection) as Selection;
          const result = engine.post(id, this.secrets.redact(next.text), next.id, selection, undefined, undefined, undefined, undefined, 'user');
          if (result !== 'started' && result !== 'duplicate') return;
          this.cancel(id, next.id);
          if (result === 'started') return;
        }
      });
    };
    const kick = (id: string) => void dispatch(id).catch((error: unknown) => {
      logger.error('could not start a chat follow-up', { sessionId: id, ...describeError(error) });
    });
    const unsubscribe = log.subscribe(kick);
    return { kick, close() { closed = true; unsubscribe(); } };
  }
}
