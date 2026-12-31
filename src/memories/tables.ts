import type { Db } from '../db.js';

export const SOURCE_KINDS = ['said', 'guess', 'web', 'file'] as const;
/** The user said it, a Bot concluded it, or a web page or a file says it. */
export type SourceKind = (typeof SOURCE_KINDS)[number];

const KINDS = SOURCE_KINDS.map((kind) => `'${kind}'`).join(', ');

/**
 * Gives each fact its sources, its limits in time and what replaced it. A replaced fact stays a row of its own, so going back to an
 * earlier fact adds a new row and the history stays true. What an older fact does not say stays empty.
 */
export function traceMemories(db: Db): void {
  db.exec(`
    ALTER TABLE memories ADD COLUMN applies TEXT;
    ALTER TABLE memories ADD COLUMN kind TEXT CHECK (kind IN (${KINDS}));
    ALTER TABLE memories ADD COLUMN official INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE memories ADD COLUMN said_at TEXT;
    ALTER TABLE memories ADD COLUMN ends_on TEXT;
    ALTER TABLE memories ADD COLUMN recheck_on TEXT;
    ALTER TABLE memories ADD COLUMN replaced_by INTEGER;
    ALTER TABLE memories ADD COLUMN replaced_at TEXT;
    ALTER TABLE memories ADD COLUMN instead_of INTEGER;
    ALTER TABLE memories ADD COLUMN disagrees_with INTEGER;
    ALTER TABLE memories ADD COLUMN share_refused INTEGER NOT NULL DEFAULT 0;
    DROP INDEX one_memory_per_fact_in_scope;
    CREATE UNIQUE INDEX one_current_memory_per_fact ON memories (COALESCE(scope, ''), fact_key) WHERE replaced_at IS NULL;
    CREATE INDEX memories_by_replacement ON memories (replaced_by) WHERE replaced_by IS NOT NULL;
    CREATE TABLE memory_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      memory_id INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      call_id TEXT NOT NULL,
      saved_by TEXT,
      scope TEXT,
      kind TEXT CHECK (kind IN (${KINDS})),
      seq INTEGER,
      passage TEXT,
      place TEXT,
      said_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (memory_id, session_id, call_id)
    ) STRICT;
    CREATE INDEX memory_sources_by_call ON memory_sources (session_id, call_id);
  `);
  fillSources(db);
}

/** Names the call that saved each fact without a source. That is all an older Skydocked kept. */
export function fillSources(db: Db): void {
  db.exec(`
    INSERT INTO memory_sources (memory_id, session_id, call_id, saved_by, scope, created_at)
      SELECT id, session_id, call_id, COALESCE(scope,
        (SELECT json_extract(body, '$.persona.id') FROM events WHERE session_id = memories.session_id AND kind = 'turn_started'
          AND json_extract(body, '$.persona.id') IS NOT NULL ORDER BY seq DESC LIMIT 1),
        (SELECT bot FROM chat_tasks WHERE session_id = memories.session_id)), scope, created_at
      FROM memories WHERE id NOT IN (SELECT memory_id FROM memory_sources) ORDER BY id;
  `);
}
