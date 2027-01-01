import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { addCallsToChats, addChatTasks } from './chat-tables.js';
import { addFollowUpTables } from './chat-follow-ups.js';
import { backUpDatabase, removeBackups, removeOldBackups } from './db-backup.js';
import { factKey } from './facts.js';
import { errorMessage } from './logger.js';
import { traceMemories } from './memories/tables.js';
import { indexCallResults, indexMessages } from './search.js';
import { addSuggestionTables } from './routines/suggestion-tables.js';
import { recordTriggerEvents } from './triggers/tables.js';
import { windowsPrivateStorage } from './windows-storage.js';

export type Db = Database.Database;

const BUSY_TIMEOUT_MS = 5_000;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS events_by_session ON events (session_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS one_turn_per_id ON events (session_id, json_extract(body, '$.turnId')) WHERE kind = 'turn_started';
CREATE INDEX IF NOT EXISTS turns_by_id ON events (json_extract(body, '$.turnId')) WHERE kind = 'turn_started';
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

function scopeMemories(db: Db): void {
  db.exec(`
    ALTER TABLE memories ADD COLUMN scope TEXT;
    DROP INDEX one_memory_per_fact;
    CREATE UNIQUE INDEX one_memory_per_fact_in_scope ON memories (COALESCE(scope, ''), fact_key);
  `);
}

function decideOnSkills(db: Db): void {
  db.exec(`
    CREATE TABLE skill_decisions (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      provider TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
      decided_at TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX one_approved_version_per_skill ON skill_decisions (slug) WHERE decision = 'approved';
  `);
}

function addDictionary(db: Db) {
  db.exec('CREATE TABLE dictionary_words (word_key TEXT PRIMARY KEY, word TEXT NOT NULL) STRICT, WITHOUT ROWID');
}

function addRoutineAlerts(db: Db): void {
  db.exec(`
    CREATE TABLE routine_alerts (
      routine_id TEXT PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
      value TEXT,
      generation TEXT
    ) STRICT;
    ALTER TABLE routine_runs ADD COLUMN alert_generation TEXT;
  `);
}

/** The skills of the providers need no approval any more. One whose newest version the user had rejected stays off. */
function chooseSkillAccess(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_groups (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      bots TEXT NOT NULL
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS skill_access (
      source TEXT NOT NULL CHECK (source IN ('provider', 'obsidian')),
      slug TEXT NOT NULL,
      category TEXT,
      summary TEXT,
      described TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      bots TEXT,
      PRIMARY KEY (source, slug)
    ) STRICT, WITHOUT ROWID;
    INSERT OR IGNORE INTO skill_access (source, slug, enabled)
      SELECT 'provider', slug, 0 FROM (SELECT slug, decision, max(decided_at) FROM skill_decisions GROUP BY slug, provider)
      GROUP BY slug HAVING max(decision = 'approved') = 0;
  `);
}

// SCHEMA stays as it was before versioning. Add later changes here, and never edit or reorder a released entry.
const MIGRATIONS: ReadonlyArray<(db: Db) => void> = [
  (db) => {
    db.exec(SCHEMA);
    describeMemories(db);
  },
  scopeMemories,
  indexMessages,
  decideOnSkills,
  addDictionary,
  recordTriggerEvents,
  addRoutineAlerts,
  (db) => {
    // Earlier follow-up builds used version 7 for the queue tables.
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'routine_alerts' AND type = 'table'").get()) addRoutineAlerts(db);
    addFollowUpTables(db);
  },
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS retired_chat_queues (
        owner TEXT NOT NULL,
        session_id TEXT NOT NULL,
        operation_id TEXT,
        PRIMARY KEY (owner, session_id)
      ) STRICT;
    `);
  },
  addSuggestionTables,
  addChatTasks,
  chooseSkillAccess,
  addCallsToChats,
  indexCallResults,
  traceMemories,
];

const versionOf = (db: Db) => Number(db.pragma('user_version', { simple: true }));

function refuseNewer(db: Db, path: string, version: number): never {
  // SQLite writes the write-ahead log into the database when the last connection closes, unless that connection is read-only.
  const reader = new Database(path, { readonly: true });
  reader.pragma('user_version');
  db.close();
  reader.close();
  throw new Error(`the database has version ${version}, but this agentd knows only version ${MIGRATIONS.length}. Install a newer agentd.`);
}

function migrate(db: Db, path: string, version: number): void {
  const upgrade = { backup: null as string | null, isCommitting: false };
  try {
    db.transaction(() => {
      if (versionOf(db) !== version) throw new Error('another program changed its version');
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get() !== undefined) {
        removeOldBackups(path);
        upgrade.backup = backUpDatabase(path, version);
      }
      for (const change of MIGRATIONS.slice(version)) change(db);
      db.pragma(`user_version = ${MIGRATIONS.length}`);
      upgrade.isCommitting = true;
    }).immediate();
  } catch (error) {
    const versions = `the database from version ${version} to version ${MIGRATIONS.length}`;
    const isLocked = error instanceof Database.SqliteError && error.code === 'SQLITE_BUSY';
    if (upgrade.backup !== null && upgrade.isCommitting && !isLocked)
      throw new Error(`could not confirm the upgrade of ${versions}. The old version is in ${upgrade.backup}: ${errorMessage(error)}`, { cause: error });
    if (upgrade.backup !== null) removeBackups([upgrade.backup]);
    throw new Error(`could not upgrade ${versions}, so it was left unchanged: ${errorMessage(error)}`, { cause: error });
  }
  if (upgrade.backup !== null) removeOldBackups(path, upgrade.backup);
}

export function openDatabase(path: string): Db {
  const db = new Database(path, { timeout: BUSY_TIMEOUT_MS });
  try {
    const version = versionOf(db);
    if (version > MIGRATIONS.length) refuseNewer(db, path, version);
    const files = [path, `${path}-wal`, `${path}-shm`].filter(existsSync);
    if (process.platform === 'win32') windowsPrivateStorage(files, { action: 'secureFiles' });
    else for (const file of files) chmodSync(file, 0o600);
    db.pragma('synchronous = FULL');
    if (version < MIGRATIONS.length) migrate(db, path, version);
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
