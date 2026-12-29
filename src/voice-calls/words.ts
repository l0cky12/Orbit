import { chmodSync } from 'node:fs';
import type { Db } from '../db.js';
import type { EventBody } from '../events.js';
import { windowsPrivateStorage } from '../windows-storage.js';

/** What the event log keeps of a step of a call: who did what and when, and nothing that was said. */
export function withoutWords(body: EventBody): EventBody {
  switch (body.kind) {
    case 'turn_started':
      return { ...body, text: '', context: '' };
    case 'turn_steered':
      return { ...body, text: '' };
    case 'assistant_message':
      return { ...body, content: [] };
    case 'segment_started':
      return { ...body, summary: body.summary && { ...body.summary, text: '' } };
    default:
      return body;
  }
}

/**
 * What was said in calls that have no saved report yet. The event log is append-only, and search, previews, notifications,
 * exports and backups read it. So the words live in a file of their own, which only a read of the call itself opens.
 */
export class CallWords {
  readonly #isCall;
  readonly #put;
  readonly #of;
  readonly #forget;
  readonly #sessions;
  readonly #asides;

  constructor(db: Db, path: string) {
    db.prepare('ATTACH DATABASE ? AS call_words').run(path);
    // Deleted words are overwritten. A rollback journal goes away with each commit, and a write-ahead log would keep them.
    db.pragma('call_words.secure_delete = ON');
    db.pragma('call_words.journal_mode = DELETE');
    db.exec('CREATE TABLE IF NOT EXISTS call_words.words (seq INTEGER PRIMARY KEY, session_id TEXT NOT NULL, body TEXT NOT NULL) STRICT');
    if (process.platform === 'win32') windowsPrivateStorage([path], { action: 'secureFiles' });
    else chmodSync(path, 0o600);
    this.#isCall = db.prepare<[string], number>(`SELECT 1 FROM events WHERE session_id = ? AND kind = 'session_created' AND json_extract(body, '$.origin.kind') = 'call'`).pluck();
    this.#put = db.prepare<[number | bigint, string, string]>('INSERT INTO call_words.words (seq, session_id, body) VALUES (?, ?, ?)');
    this.#of = db.prepare<[string], { seq: number; body: string }>('SELECT seq, body FROM call_words.words WHERE session_id = ?');
    const asides = `SELECT session_id FROM events WHERE kind = 'session_created' AND json_extract(body, '$.origin.during') = @callId
      AND session_id IN (SELECT session_id FROM chat_tasks WHERE call = 1 AND parent = (SELECT parent FROM chat_tasks WHERE session_id = @callId))`;
    this.#asides = db.prepare<{ callId: string }, string>(`${asides} ORDER BY seq`).pluck();
    this.#forget = db.prepare<{ callId: string }>(`DELETE FROM call_words.words WHERE session_id = @callId OR session_id IN (${asides})`);
    this.#sessions = db.prepare<[], string>(`SELECT session_id FROM (SELECT session_id, MIN(seq) AS seq FROM call_words.words GROUP BY session_id) AS said
      WHERE NOT EXISTS (SELECT 1 FROM events WHERE session_id = said.session_id AND kind = 'session_created' AND json_extract(body, '$.origin.during') IS NOT NULL) ORDER BY seq`).pluck();
  }

  isCall(sessionId: string): boolean {
    return this.#isCall.get(sessionId) !== undefined;
  }

  put(seq: number | bigint, sessionId: string, body: string): void {
    this.#put.run(seq, sessionId, body);
  }

  of(sessionId: string): Map<number, string> {
    return new Map(this.#of.all(sessionId).map(({ seq, body }) => [seq, body]));
  }

  /** The calls whose words are still here, oldest first. */
  sessions(): string[] {
    return this.#sessions.all();
  }

  /** The sessions that answered questions on the side of a call, oldest first. */
  asidesOf(callId: string): string[] {
    return this.#asides.all({ callId });
  }

  /** Deletes what was said in a call, and on its side. */
  forget(callId: string): void {
    this.#forget.run({ callId });
  }
}
