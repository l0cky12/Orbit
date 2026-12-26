import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../../db.js';

const VERSION = 1;
/** Builds from before version 1 have some of these tables without the newer columns. Their triggers and their list of deliveries stay, so no reply is posted twice. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS triggers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workspace TEXT NOT NULL,
  routine TEXT NOT NULL,
  filter TEXT NOT NULL,
  enabled INTEGER NOT NULL
) STRICT;
ALTER TABLE triggers ADD COLUMN since INTEGER NOT NULL DEFAULT 0;
DROP TABLE IF EXISTS matches;
CREATE TABLE matches (
  trigger_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  event TEXT NOT NULL,
  state TEXT NOT NULL,
  run_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (trigger_id, dedupe_key)
) STRICT;
DROP TABLE IF EXISTS inbox;
CREATE TABLE inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  type TEXT NOT NULL,
  signal TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (dedupe_key, type)
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries (turn_id TEXT PRIMARY KEY, at TEXT NOT NULL) STRICT;
ALTER TABLE deliveries RENAME TO old_deliveries;
CREATE TABLE deliveries (turn_id TEXT PRIMARY KEY, at TEXT NOT NULL, is_settled INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO deliveries SELECT turn_id, at, 1 FROM old_deliveries;
DROP TABLE old_deliveries;
`;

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
        db.exec(SCHEMA);
        db.pragma(`user_version = ${VERSION}`);
      }).immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
