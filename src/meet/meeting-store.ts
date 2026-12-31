import type { Db } from '../db.js';
import type { Report } from './report.js';
import { noNotes, type RunningNotes } from './running-notes.js';
import type { Line } from './transcript.js';

/** `none` for a call that stayed on this computer, and while it still goes on. */
export type Outcome = 'none' | 'writing' | 'ready' | 'failed';
export type CatchUp = { id: number; at: string; points: string[] };
/** What a list of meetings needs. The words are in a column of their own, because they are long. */
export type Head = { title: string | null; isLocal: boolean; provider: string | null; outcome: Outcome; hasWords: boolean; /** When the user last took the words away from every model. */ takenBackAt?: string };
type Body = { guests: string[]; lines: Line[]; notes: RunningNotes; report: Report | null; catchUps: CatchUp[] };
type About = { id: string; bot: string; startedAt: string; endedAt: string | null; notice: string };
export type Meeting = About & { session: string; head: Head; body: Body };
/** From before reports: notes in plain text. `summary` is null when no model wrote them. */
export type OldMeeting = About & { summary: string | null; notes: string; transcript: string };
export type Listed = About & Head;
type HeadRow = About & { head: string | null; hasNotes: number; summary: number };
type FullRow = About & { session: string; head: string | null; body: string | null; notes: string; captions: string; summary: number };

const ABOUT = 'id, bot, started_at AS startedAt, finished_at AS endedAt, notice';
/** Without a summary, the user kept the call away from every model. */
const oldHead = ({ hasNotes, summary }: HeadRow): Head => ({ title: null, isLocal: !summary, provider: null, outcome: 'none', hasWords: !!hasNotes });
export const isOld = (meeting: Meeting | OldMeeting): meeting is OldMeeting => 'transcript' in meeting;

/** The recorded calls. Everything about one is in its row, so deleting the row deletes its words, notes and report. */
export class MeetingStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS meet_notes (
        id TEXT PRIMARY KEY, bot TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        notes TEXT NOT NULL DEFAULT '', captions TEXT NOT NULL DEFAULT '',
        summary INTEGER NOT NULL DEFAULT 0, notice TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meet_by_bot ON meet_notes(bot, started_at DESC);
      CREATE TABLE IF NOT EXISTS meet_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), keep_local INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS meet_deleted (id TEXT PRIMARY KEY, bot TEXT NOT NULL, at TEXT NOT NULL) STRICT;
    `);
    // An older Skydocked ignores these columns, so going back to it still works.
    const columns = new Set(db.prepare<[], string>("SELECT name FROM pragma_table_info('meet_notes')").pluck().all());
    for (const name of ['session', 'head', 'body']) if (!columns.has(name)) db.exec(`ALTER TABLE meet_notes ADD COLUMN ${name} TEXT`);
    // A call that an older Skydocked was in when it stopped. Without an end it would not be listed, and nobody could delete it.
    db.prepare("UPDATE meet_notes SET finished_at = ?, notice = 'Skydocked stopped before this meeting finished.' WHERE finished_at IS NULL AND head IS NULL").run(new Date().toISOString());
  }

  /** Since when every call stays on this computer, or null. */
  get keepsLocalSince(): string | null {
    const since = this.#db.prepare<[], number>('SELECT keep_local FROM meet_settings').pluck().get();
    return since ? new Date(since).toISOString() : null;
  }

  setKeepLocal(on: boolean): void {
    if (on === !!this.keepsLocalSince) return;
    this.#db.prepare('INSERT INTO meet_settings VALUES (1, ?) ON CONFLICT DO UPDATE SET keep_local = excluded.keep_local').run(on ? Date.now() : 0);
  }

  add(about: Pick<Meeting, 'id' | 'bot' | 'session' | 'startedAt'>, head: Pick<Head, 'title' | 'isLocal' | 'provider'>, guests: string[]): Meeting {
    const meeting: Meeting = { ...about, endedAt: null, notice: '', head: { ...head, outcome: 'none', hasWords: false }, body: { guests, lines: [], notes: noNotes(), report: null, catchUps: [] } };
    this.#db.prepare('INSERT INTO meet_notes (id, bot, session, started_at) VALUES (@id, @bot, @session, @startedAt)').run(about);
    this.save(meeting);
    return meeting;
  }

  /** False when the meeting was deleted in the meantime. */
  save({ id, endedAt, notice, head, body }: Meeting): boolean {
    const values = { id, endedAt, notice, head: JSON.stringify(head), body: JSON.stringify(body) };
    return this.#db.prepare('UPDATE meet_notes SET finished_at = @endedAt, notice = @notice, head = @head, body = @body WHERE id = @id').run(values).changes > 0;
  }

  find(id: string): Meeting | OldMeeting | null {
    const row = this.#db.prepare<[string], FullRow>(`SELECT ${ABOUT}, session, head, body, notes, captions, summary FROM meet_notes WHERE id = ?`).get(id);
    if (!row) return null;
    const { session, head, body, notes, captions, summary, ...about } = row;
    if (head === null || body === null) return { ...about, summary: summary ? notes : null, notes, transcript: captions };
    return { ...about, session, head: JSON.parse(head) as Head, body: JSON.parse(body) as Body };
  }

  get(id: string): Meeting | null {
    const meeting = this.find(id);
    return meeting && !isOld(meeting) ? meeting : null;
  }

  /** The finished calls, newest first. */
  list(): Listed[] {
    const rows = this.#db.prepare<[], HeadRow>(`SELECT ${ABOUT}, head, notes <> '' OR captions <> '' AS hasNotes, summary FROM meet_notes WHERE finished_at IS NOT NULL ORDER BY started_at DESC`).all();
    return rows.map(({ hasNotes, summary, head, ...about }) => ({ ...about, ...(head ? (JSON.parse(head) as Head) : oldHead({ ...about, head, hasNotes, summary })) }));
  }

  latest(session: string, outcome: Outcome): string | undefined {
    return this.#db.prepare<[string, string], string>("SELECT id FROM meet_notes WHERE session = ? AND json_extract(head,'$.outcome') = ? ORDER BY started_at DESC").pluck().get(session, outcome);
  }

  /** What a crash or a restart cut off. */
  unfinished(): Meeting[] {
    const ids = this.#db.prepare<[], string>("SELECT id FROM meet_notes WHERE head IS NOT NULL AND (finished_at IS NULL OR json_extract(head,'$.outcome') = 'writing')").pluck().all();
    return ids.flatMap((id) => this.get(id) ?? []);
  }

  /** Keeps only when it was deleted, so that what a Bot wrote from it stays away from models too. */
  remove(id: string): boolean {
    return this.#db.transaction(() => {
      this.#db.prepare('INSERT OR IGNORE INTO meet_deleted SELECT id, bot, ? FROM meet_notes WHERE id = ?').run(new Date().toISOString(), id);
      return this.#db.prepare('DELETE FROM meet_notes WHERE id = ?').run(id).changes > 0;
    })();
  }

  /** When a call was deleted, or the last one of a Bot. */
  deletedAt({ id = null, bot = null }: { id?: string | null; bot?: string | null }): string | null {
    return this.#db.prepare<[string | null, string | null], string | null>('SELECT MAX(at) FROM meet_deleted WHERE id = ? OR bot = ?').pluck().get(id, bot) ?? null;
  }

  /** The Bot that a call belongs to, also after it was deleted. */
  botOf(id: string): string | null {
    return this.#db.prepare<[string, string], string>('SELECT bot FROM meet_notes WHERE id = ? UNION SELECT bot FROM meet_deleted WHERE id = ?').pluck().get(id, id) ?? null;
  }

  forget(bot: string): void {
    this.#db.prepare('DELETE FROM meet_notes WHERE bot = ?').run(bot);
    this.#db.prepare('DELETE FROM meet_deleted WHERE bot = ?').run(bot);
  }
}
