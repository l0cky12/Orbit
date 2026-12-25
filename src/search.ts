import type { Db } from './db.js';
import type { Secrets } from './secrets.js';

export type MessageHit = { sessionId: string; title: string; seq: number; role: 'user' | 'assistant'; at: string; snippet: string[]; rank: number };
export type MessageQuery = { query: string; sessions?: string[] | undefined; limit: number };

type Row = Omit<MessageHit, 'snippet'> & { marked: string };

const MARK = '\u0001';
const SNIPPET_TOKENS = 18;

export function indexMessages(db: Db): void {
  db.exec(`
    CREATE VIEW messages AS
      SELECT seq, session_id, iif(kind = 'turn_started', 'user', 'assistant') AS role, created_at,
        iif(kind = 'turn_started', json_extract(body, '$.text'), (
          SELECT group_concat(json_extract(value, '$.text'), char(10, 10)) FROM json_each(body, '$.content') WHERE json_extract(value, '$.type') = 'text'
        )) AS text
      FROM events WHERE kind IN ('turn_started', 'assistant_message');
    CREATE VIRTUAL TABLE message_index USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TRIGGER index_new_message AFTER INSERT ON events BEGIN
      INSERT INTO message_index (rowid, text) SELECT seq, text FROM messages WHERE seq = NEW.seq AND text <> '';
    END;
    CREATE TRIGGER forget_deleted_message AFTER DELETE ON events BEGIN
      DELETE FROM message_index WHERE rowid = OLD.seq;
    END;
    INSERT INTO message_index (rowid, text) SELECT seq, text FROM messages WHERE text <> '';
  `);
}

/* A quoted string is plain text to FTS5, so no word can act as an operator. */
const matchOf = (query: string) => (query.match(/[^\s"\0]+/g) ?? []).map((word) => `"${word}"*`).join(' ');

export class MessageSearch {
  readonly #db: Db;
  readonly #secrets: Secrets;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    db.function('has_secret', (text) => Number(secrets.redact(String(text)) !== text));
  }

  /* A match alone tells the caller what a message says, so a message with a secret in it is not found at all. */
  find({ query, sessions, limit }: MessageQuery): { hits: MessageHit[]; total: number } {
    const match = matchOf(query);
    if (!match) return { hits: [], total: 0 };
    const within = sessions ? JSON.stringify(sessions) : null;
    const found = `FROM message_index JOIN messages ON messages.seq = message_index.rowid
      WHERE message_index MATCH ? AND (? IS NULL OR messages.session_id IN (SELECT value FROM json_each(?)))
        AND NOT has_secret(message_index.text)`;
    const rows = this.#db
      .prepare<unknown[], Row>(
        `SELECT messages.session_id AS sessionId, messages.seq, messages.role, messages.created_at AS at, rank,
           snippet(message_index, 0, '${MARK}', '${MARK}', '…', ${SNIPPET_TOKENS}) AS marked,
           (SELECT json_extract(body, '$.title') FROM events WHERE session_id = messages.session_id AND kind = 'session_created') AS title
         ${found} ORDER BY rank, messages.seq DESC LIMIT ?`,
      )
      .all(match, within, within, limit);
    const total = this.#db.prepare<unknown[], number>(`SELECT count(*) ${found}`).pluck().get(match, within, within) ?? 0;
    const hits = rows.map(({ marked, title, ...hit }) => ({ ...hit, title: this.#secrets.redact(title), snippet: marked.split(MARK) }));
    return { hits, total };
  }
}
