import type { Db } from '../db.js';

export const SOURCE_KINDS = ['said', 'guess', 'web', 'file', 'message'] as const;
/** The user said it, a Bot concluded it, or a web page, a file, or an email, message or connected app says it. */
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * A fact holds as long as one of its sources does, so each source keeps its own dates. `memory_relations` records that one fact replaced
 * another or disagrees with it, and which source decided that. Nothing overwrites a fact, so what counts now is worked out when it is read, and Undo takes away only
 * what it added. What an older fact does not say stays empty.
 */
export function traceMemories(db: Db): void {
  db.exec(`
    ALTER TABLE memories ADD COLUMN applies TEXT;
    ALTER TABLE memories ADD COLUMN share_refused INTEGER NOT NULL DEFAULT 0;
    DROP INDEX one_memory_per_fact_in_scope;
    CREATE INDEX memories_by_fact ON memories (fact_key);
    CREATE TABLE memory_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      memory_id INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      call_id TEXT NOT NULL,
      saved_by TEXT,
      kind TEXT CHECK (kind IN (${SOURCE_KINDS.map((kind) => `'${kind}'`).join(', ')})),
      official INTEGER NOT NULL DEFAULT 0,
      seq INTEGER,
      passage TEXT,
      place TEXT,
      said_at TEXT,
      ends_on TEXT,
      recheck_on TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (memory_id, session_id, call_id)
    ) STRICT;
    CREATE INDEX memory_sources_by_call ON memory_sources (session_id, call_id);
    CREATE TABLE memory_relations (
      fact_id INTEGER NOT NULL,
      other_id INTEGER NOT NULL,
      source_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('replaced', 'disagrees')),
      until TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (fact_id, other_id, source_id)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX memory_relations_by_other ON memory_relations (other_id);
  `);
  fillSources(db);
}

/** Names the call that saved each fact without a source. That is all an older Skydocked kept. */
export function fillSources(db: Db): void {
  db.exec(`
    INSERT INTO memory_sources (memory_id, session_id, call_id, saved_by, created_at)
      SELECT id, session_id, call_id, COALESCE(scope,
        (SELECT json_extract(body, '$.persona.id') FROM events WHERE session_id = memories.session_id AND kind = 'turn_started'
          AND json_extract(body, '$.persona.id') IS NOT NULL ORDER BY seq DESC LIMIT 1),
        (SELECT bot FROM chat_tasks WHERE session_id = memories.session_id)), created_at
      FROM memories WHERE id NOT IN (SELECT memory_id FROM memory_sources) ORDER BY id;
  `);
}
