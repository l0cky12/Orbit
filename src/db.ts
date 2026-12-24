import { chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { backUpDatabase, newBackupPath, removeOldBackups } from './db-backup.js';
import { factKey } from './facts.js';
import { errorMessage } from './logger.js';

export type Db = Database.Database;

// Waiting for a lock blocks the whole daemon, so this stays below the 10 seconds that Orbit gives a request.
export const BUSY_TIMEOUT_MS = 5_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS events_by_session ON events (session_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS one_turn_per_id ON events (session_id, json_extract(body, '$.turnId')) WHERE kind = 'turn_started';
CREATE UNIQUE INDEX IF NOT EXISTS one_step_per_call ON events (session_id, kind, json_extract(body, '$.callId'))
  WHERE kind IN ('tool_call', 'waiting_approval', 'approval_decided', 'tool_started', 'tool_result');
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  session_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (session_id, call_id)
) STRICT;

CREATE TABLE IF NOT EXISTS cron_jobs (
  id TEXT PRIMARY KEY,
  expression TEXT NOT NULL,
  timezone TEXT NOT NULL,
  prompt TEXT NOT NULL,
  next_run_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS cron_runs (
  job_id TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  fired_at TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (job_id, scheduled_for)
) STRICT;

CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule TEXT NOT NULL,
  paused INTEGER NOT NULL,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  scheduled_for TEXT,
  started_at TEXT NOT NULL,
  session_id TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS runs_by_routine ON routine_runs(routine_id);
`;

function describeMemories(db: Db): void {
  db.exec(`
    ALTER TABLE memories ADD COLUMN category TEXT NOT NULL DEFAULT 'world' CHECK (category IN ('user_profile', 'world', 'behavior', 'workstream'));
    ALTER TABLE memories ADD COLUMN subject TEXT;
    ALTER TABLE memories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
    ALTER TABLE memories ADD COLUMN fact_key TEXT NOT NULL DEFAULT '';
  `);
  const kept = new Map<string, number>();
  for (const { id, text, created_at: createdAt } of db.prepare<[], { id: number; text: string; created_at: string }>('SELECT id, text, created_at FROM memories ORDER BY id').all()) {
    const key = factKey(text, null);
    const original = kept.get(key);
    if (original === undefined) kept.set(key, id);
    else db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    db.prepare('UPDATE memories SET fact_key = ?, updated_at = ? WHERE id = ?').run(key, createdAt, original ?? id);
  }
  db.exec('CREATE UNIQUE INDEX one_memory_per_fact ON memories (fact_key)');
}

// SCHEMA stays as it was before versioning. Add later changes here, and never edit or reorder a released entry.
const MIGRATIONS: ReadonlyArray<(db: Db) => void> = [describeMemories];

function migrate(db: Db, path: string): void {
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version > MIGRATIONS.length) throw new Error(`the database has version ${version}, but this agentd knows only version ${MIGRATIONS.length}. Install a newer agentd.`);
  if (version === MIGRATIONS.length) return;
  const isNew = db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get() === undefined;
  const backup = isNew ? null : newBackupPath(path, version);
  try {
    db.transaction(() => {
      if (backup !== null) backUpDatabase(path, backup);
      db.exec(SCHEMA);
      for (const change of MIGRATIONS.slice(version)) change(db);
      db.pragma(`user_version = ${MIGRATIONS.length}`);
    }).immediate();
  } catch (error) {
    if (backup !== null) rmSync(backup, { force: true });
    throw new Error(`could not upgrade the database from version ${version} to version ${MIGRATIONS.length}, so it was left unchanged: ${errorMessage(error)}`, { cause: error });
  }
  if (backup !== null) removeOldBackups(path, backup);
}

export function openDatabase(path: string): Db {
  const db = new Database(path, { timeout: BUSY_TIMEOUT_MS });
  try {
    chmodSync(path, 0o600);
    db.pragma('synchronous = FULL');
    migrate(db, path);
    db.pragma('journal_mode = WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function lockHome(home: string): Db {
  const lock = new Database(join(home, 'lock.sqlite'), { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Error(`another daemon is already running with home ${home}`);
  }
  return lock;
}
