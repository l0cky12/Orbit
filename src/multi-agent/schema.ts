import type { Db } from '../db.js';

// These tables are created here and not in MIGRATIONS, so that branches which add a migration can land in any order.
const TABLES = `
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL,
  selection TEXT,
  session_id TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pending_desktop_bots (
  id TEXT PRIMARY KEY
) STRICT;

CREATE TABLE IF NOT EXISTS agent_chains (
  id TEXT PRIMARY KEY,
  hops INTEGER NOT NULL DEFAULT 0,
  spawns INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS agent_inbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL UNIQUE,
  ref TEXT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('teammate', 'room', 'subagent', 'steer')),
  source TEXT,
  text TEXT NOT NULL,
  wakes INTEGER NOT NULL,
  chain_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'running', 'done')),
  turn_id TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS open_agent_inbox ON agent_inbox (state, session_id, seq) WHERE state != 'done';

CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  parent_session TEXT NOT NULL,
  call_id TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  chain_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'stopped')),
  stopping TEXT CHECK (stopping IN ('parent', 'user', 'forgotten')),
  result TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (parent_session, call_id)
) STRICT;
CREATE INDEX IF NOT EXISTS running_subagents ON subagents (status) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL,
  seen_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, agent_id)
) STRICT;
CREATE TABLE IF NOT EXISTS room_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'agent', 'note')),
  author_id TEXT,
  author_name TEXT NOT NULL,
  text TEXT NOT NULL,
  chain_id TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_room ON room_messages (room_id, seq);

CREATE TABLE IF NOT EXISTS room_routes (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS routes_by_room ON room_routes (room_id);

-- A Bot that still works in its first session of a room answers the next message in one of these.
CREATE TABLE IF NOT EXISTS room_lanes (
  session_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  seen_seq INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS lanes_by_room ON room_lanes (room_id, agent_id);
CREATE VIEW IF NOT EXISTS room_seats AS
  SELECT room_id, agent_id, session_id, seen_seq, 0 AS lane FROM room_members
  UNION ALL SELECT room_id, agent_id, session_id, seen_seq, rowid AS lane FROM room_lanes;

-- No row means Auto. A row with no speaker means Everyone.
CREATE TABLE IF NOT EXISTS room_speakers (
  room_id TEXT PRIMARY KEY,
  agent_id TEXT
) STRICT;
-- One for each message that a speaker answers for the others.
CREATE TABLE IF NOT EXISTS room_gathers (
  request_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  speaker_id TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'collecting' CHECK (state IN ('collecting', 'asked', 'closed'))
) STRICT;
CREATE INDEX IF NOT EXISTS collecting_gathers ON room_gathers (request_id) WHERE state = 'collecting';
CREATE INDEX IF NOT EXISTS gathers_by_room ON room_gathers (room_id);
CREATE TABLE IF NOT EXISTS room_reports (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'note')),
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS reports_by_request ON room_reports (request_id, seq);
`;

export function createTables(db: Db) {
  db.exec(TABLES);
  db.transaction(() => {
    if (db.prepare(`SELECT 1 FROM pragma_table_info('room_speakers') WHERE name = 'agent_id' AND "notnull" = 1`).get()) {
      db.exec(`ALTER TABLE room_speakers RENAME TO old_speakers;
        CREATE TABLE room_speakers (room_id TEXT PRIMARY KEY, agent_id TEXT) STRICT;
        INSERT INTO room_speakers SELECT room_id, agent_id FROM old_speakers;
        DROP TABLE old_speakers;`);
    }
    if (db.prepare("SELECT 1 FROM pragma_table_info('agents') WHERE name = 'about'").get()) return;
    db.exec("ALTER TABLE agents ADD COLUMN about TEXT NOT NULL DEFAULT ''");
    // Existing Home profiles can go unchanged for the lifetime of a daemon.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'home_profile'").get()) {
      db.exec(`UPDATE agents SET about = json_extract(profile.value, '$.about')
        FROM home_profile, json_each(home_profile.preferences) AS profile
        WHERE agents.id = profile.key AND profile.type = 'object' AND json_extract(profile.value, '$.about') IS NOT NULL`);
    }
  }).immediate();
}

export class Refused extends Error {
  readonly kind: 'missing' | 'invalid' | 'conflict' | 'queued';
  constructor(kind: Refused['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}
