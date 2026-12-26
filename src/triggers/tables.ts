import type { Db } from '../db.js';

export function recordTriggerEvents(db: Db): void {
  db.exec(`
    CREATE TABLE trigger_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      routine_id TEXT NOT NULL REFERENCES routines (id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      received_at TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('matched', 'filtered', 'cooldown', 'rate_limited', 'paused')),
      reason TEXT NOT NULL,
      session_id TEXT
    ) STRICT;
    CREATE INDEX trigger_events_by_routine ON trigger_events (routine_id, received_at);
    CREATE TABLE trigger_seen (
      routine_id TEXT NOT NULL REFERENCES routines (id) ON DELETE CASCADE,
      dedupe_key TEXT NOT NULL,
      seen_at TEXT NOT NULL,
      PRIMARY KEY (routine_id, dedupe_key)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE trigger_polls (
      routine_id TEXT PRIMARY KEY REFERENCES routines (id) ON DELETE CASCADE,
      cursor TEXT NOT NULL
    ) STRICT;
  `);
}
