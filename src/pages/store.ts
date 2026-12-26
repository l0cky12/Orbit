import { randomBytes } from 'node:crypto';
import type { Db } from '../db.js';
import type { Secrets } from '../secrets.js';

/** This only makes the tables. A later change to them needs an entry in `MIGRATIONS` in src/db.ts, because `IF NOT EXISTS` leaves an old table as it is. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS page_revisions (
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  session_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (page_id, version),
  UNIQUE (session_id, call_id)
) STRICT;
CREATE TABLE IF NOT EXISTS page_shares (
  page_id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
) STRICT;
`;

export const MAX_CONTENT_CHARS = 100_000;
export const MAX_TITLE_CHARS = 200;

export type Revision = { id: string; version: number; title: string; updatedAt: string };
export type Page = Revision & { content: string };
export type Draft = { title: string; content: string };
/** The call that makes a revision. A call that runs again after a crash finds the revision it already made. */
export type Source = { sessionId: string; callId: string };

export class PageError extends Error {
  readonly kind: 'missing' | 'refused';
  constructor(kind: PageError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

const REVISION = 'page_id AS id, version, title, created_at AS updatedAt';

export class PageStore {
  readonly #db: Db;
  readonly #secrets: Secrets;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    db.exec(SCHEMA);
  }

  list(): Revision[] {
    const newest = `SELECT ${REVISION}, MAX(version) FROM page_revisions GROUP BY page_id ORDER BY created_at DESC, page_id`;
    return this.#clean(this.#db.prepare<[], Revision>(newest).all().map(({ id, version, title, updatedAt }) => ({ id, version, title, updatedAt })));
  }

  /** The newest version, unless `version` names an older one. */
  get(id: string, version?: number): Page {
    const page = this.#db
      .prepare<[string, number | null, number | null], Page>(`SELECT ${REVISION}, content FROM page_revisions WHERE page_id = ? AND (? IS NULL OR version = ?) ORDER BY version DESC LIMIT 1`)
      .get(id, version ?? null, version ?? null);
    if (page) return this.#clean(page);
    if (version !== undefined && this.#exists(id)) throw new PageError('missing', `the Page ${id} has no version ${version}`);
    throw new PageError('missing', `there is no Page with the id ${id}`);
  }

  revisions(id: string): Revision[] {
    return this.#clean(this.#db.prepare<[string], Revision>(`SELECT ${REVISION} FROM page_revisions WHERE page_id = ? ORDER BY version DESC`).all(id));
  }

  create(draft: Draft, source: Source): Page {
    return this.#db.transaction(() => this.madeBy(source) ?? this.#add(`page_${randomBytes(8).toString('hex')}`, 1, draft, source)).immediate();
  }

  /** Saves the version after `readVersion`, which the draft was made from. */
  edit(id: string, readVersion: number, given: Draft, source: Source): Page {
    return this.#db
      .transaction(() => {
        const made = this.madeBy(source);
        if (made) return made;
        const page = this.get(id);
        if (page.version !== readVersion) throw new PageError('refused', `the Page is at version ${page.version} now, not ${readVersion}. Read it again, then edit it`);
        const draft = this.#clean(given);
        if (draft.title === page.title && draft.content === page.content) throw new PageError('refused', 'the edit changes nothing, so no new version was saved');
        return this.#add(id, page.version + 1, draft, source);
      })
      .immediate();
  }

  sharedAs(id: string): string | null {
    return this.#db.prepare<[string], { token: string }>('SELECT token FROM page_shares WHERE page_id = ?').get(id)?.token ?? null;
  }

  share(id: string): string {
    this.get(id);
    const known = this.sharedAs(id);
    if (known !== null) return known;
    const token = randomBytes(32).toString('base64url');
    this.#db.prepare('INSERT INTO page_shares (page_id, token, created_at) VALUES (?, ?, ?)').run(id, token, new Date().toISOString());
    return token;
  }

  unshare(id: string): void {
    this.get(id);
    this.#db.prepare('DELETE FROM page_shares WHERE page_id = ?').run(id);
  }

  shared(token: string): Page | null {
    const share = this.#db.prepare<[string], { id: string }>('SELECT page_id AS id FROM page_shares WHERE token = ?').get(token);
    return share ? this.get(share.id) : null;
  }

  /** Runs on the way in and on the way out, because a secret can be saved after the Page that holds it. */
  #clean = <T>(value: T): T => this.#secrets.redactDeep(value);

  #exists = (id: string) => this.#db.prepare('SELECT 1 FROM page_revisions WHERE page_id = ? LIMIT 1').get(id) !== undefined;

  madeBy({ sessionId, callId }: Source): Page | null {
    const made = this.#db.prepare<[string, string], Page>(`SELECT ${REVISION}, content FROM page_revisions WHERE session_id = ? AND call_id = ?`).get(sessionId, callId);
    return made ? this.#clean(made) : null;
  }

  #add(id: string, version: number, draft: Draft, { sessionId, callId }: Source): Page {
    const { title, content } = this.#clean(draft);
    this.#db
      .prepare('INSERT INTO page_revisions (page_id, version, title, content, session_id, call_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, version, title, content, sessionId, callId, new Date().toISOString());
    return this.get(id, version);
  }
}
