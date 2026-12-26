import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../../db.js';

const VERSION = 2;
/**
 * Keeps the triggers of an older build, the events that matched them, and a post that it did not finish. A copy of such an event that Slack sends again then starts nothing.
 * What the older build had not posted or started is dropped, because it did not record enough to be safe.
 */
const UPGRADE = `
ALTER TABLE triggers RENAME TO old_triggers;
CREATE TABLE triggers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workspace TEXT NOT NULL,
  routine TEXT NOT NULL,
  filter TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  since INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO triggers SELECT id, name, workspace, routine, filter, enabled, 0 FROM old_triggers;
DROP TABLE old_triggers;
ALTER TABLE matches RENAME TO old_matches;
CREATE TABLE matches (
  trigger_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  event TEXT NOT NULL,
  state TEXT NOT NULL,
  run_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (trigger_id, dedupe_key)
) STRICT;
INSERT INTO matches SELECT trigger_id, dedupe_key, event, CASE state WHEN 'started' THEN 'started' ELSE 'dropped' END, '', at FROM old_matches ORDER BY rowid;
DROP TABLE old_matches;
DROP TABLE IF EXISTS inbox;
CREATE TABLE inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  type TEXT NOT NULL,
  signal TEXT,
  at TEXT NOT NULL,
  UNIQUE (dedupe_key, type)
) STRICT;
CREATE INDEX inbox_waiting ON inbox (team, id) WHERE signal IS NOT NULL;
ALTER TABLE deliveries RENAME TO old_deliveries;
CREATE TABLE deliveries (
  session_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  routine TEXT NOT NULL,
  prompt TEXT NOT NULL,
  destination TEXT NOT NULL,
  is_posting INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO deliveries SELECT turn_id, turn_id, '', '', '', 1 FROM old_deliveries WHERE is_settled = 0;
DROP TABLE old_deliveries;
`;
/** The oldest tables that UPGRADE can read. */
const OLDEST = `
CREATE TABLE IF NOT EXISTS triggers (id TEXT PRIMARY KEY, name TEXT, workspace TEXT, routine TEXT, filter TEXT, enabled INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS matches (trigger_id TEXT, dedupe_key TEXT, event TEXT, state TEXT, at TEXT) STRICT;
CREATE TABLE IF NOT EXISTS deliveries (turn_id TEXT PRIMARY KEY) STRICT;
`;
/** An index changes no data, so it needs no version. */
const INDEXES = 'CREATE INDEX IF NOT EXISTS inbox_settled ON inbox (at) WHERE signal IS NULL';

/** Slack has its own database file, so its tables never depend on the version of the main one. */
export function openSlackDatabase(home: string): Db {
  const path = join(home, 'slack.sqlite');
  const db = new Database(path);
  try {
    chmodSync(path, 0o600);
    db.pragma('journal_mode = WAL');
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version > VERSION) throw new Error(`${path} has version ${version}, but this agentd knows only version ${VERSION}. Install a newer agentd.`);
    if (version < VERSION)
      db.transaction(() => {
        db.exec(OLDEST);
        // The first build did not record if a post was finished.
        const columns = db.pragma('table_info(deliveries)') as { name: string }[];
        if (!columns.some(({ name }) => name === 'is_settled')) db.exec('ALTER TABLE deliveries ADD COLUMN is_settled INTEGER NOT NULL DEFAULT 1');
        db.exec(UPGRADE);
        db.pragma(`user_version = ${VERSION}`);
      }).immediate();
    db.exec(INDEXES);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
