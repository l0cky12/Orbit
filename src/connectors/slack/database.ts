import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../../db.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS triggers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workspace TEXT NOT NULL,
  routine TEXT NOT NULL,
  filter TEXT NOT NULL,
  enabled INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS matches (
  trigger_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  event TEXT NOT NULL,
  state TEXT NOT NULL,
  run_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (trigger_id, dedupe_key)
) STRICT;
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  type TEXT NOT NULL,
  signal TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (dedupe_key, type)
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries (turn_id TEXT PRIMARY KEY, at TEXT NOT NULL, is_settled INTEGER NOT NULL DEFAULT 0) STRICT;
`;

/** Slack has its own database file, so its tables never depend on the version of the main one. */
export function openSlackDatabase(home: string): Db {
  const path = join(home, 'slack.sqlite');
  const db = new Database(path);
  try {
    chmodSync(path, 0o600);
    db.pragma('journal_mode = WAL');
    db.exec(SCHEMA);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
