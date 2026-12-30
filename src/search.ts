import type { Db } from './db.js';
import type { Secrets } from './secrets.js';

export type MessageHit = { sessionId: string; title: string; seq: number; role: 'user' | 'assistant'; at: string; snippet: string[]; rank: number };
export type MessageQuery = { query: string; sessions?: string[] | undefined; limit: number };

type Row = Omit<MessageHit, 'snippet'> & { marked: string; total: number };

const MARK = '\u0001';
const SNIPPET_TOKENS = 18;
const MAX_CLEARED = 50_000;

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

/** What the Bot writes after a call is a message of the chat. What was said in the call is not, and never reaches `events`. */
export function indexCallResults(db: Db): void {
  db.exec(`
    DROP VIEW messages;
    CREATE VIEW messages AS
      SELECT seq, session_id, iif(kind = 'turn_started', 'user', 'assistant') AS role, created_at,
        iif(kind IN ('turn_started', 'call_result'), json_extract(body, '$.text'), (
          SELECT group_concat(json_extract(value, '$.text'), char(10, 10)) FROM json_each(body, '$.content') WHERE json_extract(value, '$.type') = 'text'
        )) AS text
      FROM events WHERE kind IN ('turn_started', 'assistant_message', 'call_result');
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
       FROM main.message_index JOIN main.messages ON messages.seq = message_index.rowid
       WHERE message_index MATCH @match ${bounds}
         AND CASE WHEN @within IS NULL OR messages.session_id IN (SELECT value FROM json_each(@within))
                  THEN CASE WHEN cleared_message(messages.seq) THEN 1
                            ELSE check_message(messages.seq, message_index.text) END
                  ELSE 0 END
       ORDER BY rank, messages.seq DESC LIMIT @limit
     )
     SELECT coalesce(chat_tasks.parent, messages.session_id) AS sessionId, messages.seq, messages.role, messages.created_at AS at, best.rank, best.total,
       snippet(message_index, 0, '${MARK}', '${MARK}', '…', ${SNIPPET_TOKENS}) AS marked,
       (SELECT json_extract(body, '$.title') FROM events WHERE session_id = messages.session_id AND kind = 'session_created') AS title
     FROM main.message_index CROSS JOIN best ON message_index.rowid = best.seq
     CROSS JOIN main.messages ON messages.seq = best.seq
     LEFT JOIN main.chat_tasks ON chat_tasks.session_id = messages.session_id
     WHERE message_index MATCH @match
       AND message_index.rowid BETWEEN (SELECT min(seq) FROM best) AND (SELECT max(seq) FROM best)
     ORDER BY best.rank, best.seq DESC`,
  );
}

type Version = { local: bigint; external: bigint; schema: bigint };
const filters = new WeakMap<Db, ReturnType<typeof prepareFilter>>();

// SQLite functions belong to the connection. Only the running search supplies their live rules.
function prepareFilter(db: Db) {
  // An index swap by ALTER TABLE changes the schema without incrementing total_changes().
  const version = db.prepare<[], Version>(`
    SELECT total_changes() AS local, data_version AS external, schema_version AS schema
    FROM pragma_data_version, pragma_schema_version`).safeIntegers();
  let cache: (Version & { rules: object; cleared: Set<number> }) | undefined;
  let active: Secrets | undefined;

  db.function('cleared_message', (seq: number) => Number(active !== undefined && cache?.rules === active.redactionVersion && cache.cleared.has(seq)));
  db.function('check_message', (seq: number, text: unknown) => {
    if (!active || active.redact(String(text)) !== text) return 0;
    if (cache?.rules === active.redactionVersion && Number.isSafeInteger(seq) && seq > 0) {
      if (cache.cleared.size >= MAX_CLEARED) cache.cleared.clear();
      cache.cleared.add(seq);
    }
    return 1;
  });

  return (secrets: Secrets, committed: boolean, read: () => Row[]) => {
    const current = committed ? version.get() : undefined;
    const rules = secrets.redactionVersion;
    if (!current) cache = undefined;
    else if (cache?.rules !== rules || cache.local !== current.local || cache.external !== current.external || cache.schema !== current.schema) {
      cache = { ...current, rules, cleared: new Set() };
    }
    active = secrets;
    try {
      return read();
    } finally {
      active = undefined;
    }
  };
}

export class MessageSearch {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #filter;
  readonly #snapshot;
  #single?: ReturnType<typeof prepareSearch>;
  #many?: ReturnType<typeof prepareSearch>;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    this.#filter = filters.get(db) ?? prepareFilter(db);
    filters.set(db, this.#filter);
    this.#snapshot = db.transaction((query: MessageQuery) => this.#find(query, true));
  }

  /* A match alone tells the caller what a message says, so a message with a secret in it is not found at all. */
  find(query: MessageQuery): { hits: MessageHit[]; total: number } {
    // Pin the version and the FTS scan to one snapshot. Caller-owned writes could still roll back.
    return this.#db.inTransaction ? this.#find(query, false) : this.#snapshot(query);
  }

  #find({ query, sessions, limit }: MessageQuery, committed: boolean) {
    const match = matchOf(query);
    if (!match || sessions?.length === 0) return { hits: [], total: 0 };
    if (sessions) {
      const children = this.#db.prepare<[string], string>(
        'SELECT session_id FROM chat_tasks WHERE parent IN (SELECT value FROM json_each(?))',
      ).pluck().all(JSON.stringify(sessions));
      if (children.length) sessions = [...sessions, ...children];
    }
    const statement = sessions?.length === 1
      ? (this.#single ??= prepareSearch(this.#db, true))
      : (this.#many ??= prepareSearch(this.#db, false));
    // A zero-limit caller still needs one row to read the window count.
    const rows = this.#filter(this.#secrets, committed, () =>
      statement.all({ match, limit: limit === 0 ? 1 : limit, within: sessions ? JSON.stringify(sessions) : null, session: sessions?.[0] ?? null }),
    );
    const hits = rows.map(({ marked, title, total, ...hit }) => ({ ...hit, title: this.#secrets.redact(title), snippet: marked.split(MARK) }));
    return { hits: limit === 0 ? [] : hits, total: rows[0]?.total ?? 0 };
  }
}
