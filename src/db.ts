import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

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
CREATE INDEX IF NOT EXISTS runs_by_routine ON routine_runs(routine_id, started_at);
`;

export function openDatabase(path: string): Db {
  const db = new Database(path);
  chmodSync(path, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.exec(SCHEMA);
  return db;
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
