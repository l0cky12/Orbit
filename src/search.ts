import type { Db } from './db.js';
import type { Secrets } from './secrets.js';

export type MessageHit = { sessionId: string; title: string; seq: number; role: 'user' | 'assistant'; at: string; snippet: string[]; rank: number };
export type MessageQuery = { query: string; sessions?: string[] | undefined; limit: number };

type Row = Omit<MessageHit, 'snippet'> & { marked: string; total: number };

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

function prepareSearch(db: Db, singleSession: boolean) {
  // A session can be interleaved with others. Its bounds narrow the FTS scan but never replace the session check.
  const bounds = singleSession ? `AND message_index.rowid BETWEEN
    (SELECT min(seq) FROM events WHERE session_id = @session) AND
    (SELECT max(seq) FROM events WHERE session_id = @session)` : '';
  // CASE keeps out-of-scope text out of the redactor. Count the same safe rows we rank, then ask FTS for snippets only for the winners.
  // Keep FTS outside the join so one bounded prefix scan serves the entire page of snippets.
  return db.prepare<Record<string, string | number | null>, Row>(
    `WITH best AS MATERIALIZED (
       SELECT messages.seq, rank, count(*) OVER () AS total
       FROM message_index JOIN messages ON messages.seq = message_index.rowid
       WHERE message_index MATCH @match ${bounds}
         AND CASE WHEN @within IS NULL OR messages.session_id IN (SELECT value FROM json_each(@within))
                  THEN NOT has_secret(message_index.text) ELSE 0 END
       ORDER BY rank, messages.seq DESC LIMIT @limit
     )
     SELECT messages.session_id AS sessionId, messages.seq, messages.role, messages.created_at AS at, best.rank, best.total,
       snippet(message_index, 0, '${MARK}', '${MARK}', '…', ${SNIPPET_TOKENS}) AS marked,
       (SELECT json_extract(body, '$.title') FROM events WHERE session_id = messages.session_id AND kind = 'session_created') AS title
     FROM message_index CROSS JOIN best ON message_index.rowid = best.seq
     CROSS JOIN messages ON messages.seq = best.seq
     WHERE message_index MATCH @match
       AND message_index.rowid BETWEEN (SELECT min(seq) FROM best) AND (SELECT max(seq) FROM best)
     ORDER BY best.rank, best.seq DESC`,
  );
}

export class MessageSearch {
  readonly #db: Db;
  readonly #secrets: Secrets;
  #single?: ReturnType<typeof prepareSearch>;
  #many?: ReturnType<typeof prepareSearch>;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    db.function('has_secret', (text) => Number(secrets.redact(String(text)) !== text));
  }

  /* A match alone tells the caller what a message says, so a message with a secret in it is not found at all. */
  find({ query, sessions, limit }: MessageQuery): { hits: MessageHit[]; total: number } {
    const parents = new Map(this.#db.prepare<[],{session_id:string;parent:string}>('SELECT session_id, parent FROM chat_tasks').all().map(row => [row.session_id,row.parent]));
    if (sessions && parents.size) {
      const wanted = new Set(sessions);
      sessions = [...sessions,...[...parents].filter(([,parent])=>wanted.has(parent)).map(([id])=>id)];
    }
    const match = matchOf(query);
    if (!match) return { hits: [], total: 0 };
    const statement = sessions?.length === 1
      ? (this.#single ??= prepareSearch(this.#db, true))
      : (this.#many ??= prepareSearch(this.#db, false));
    // A zero-limit caller still needs one row to read the window count.
    const rows = statement.all({ match, limit: limit === 0 ? 1 : limit, within: sessions ? JSON.stringify(sessions) : null, session: sessions?.[0] ?? null });
    const hits = rows.map(({ marked, title, total, ...hit }) => ({ ...hit, sessionId: parents.get(hit.sessionId) ?? hit.sessionId, title: this.#secrets.redact(title), snippet: marked.split(MARK) }));
    return { hits: limit === 0 ? [] : hits, total: rows[0]?.total ?? 0 };
  }
}
