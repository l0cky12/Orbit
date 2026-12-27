import type { Db } from '../db.js';

export function addSuggestionTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS routine_suggestion_settings (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      consent TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS routine_suggestion_reads (
      turn TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      service TEXT NOT NULL,
      recipe TEXT NOT NULL,
      day INTEGER NOT NULL,
      minute INTEGER NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS suggestion_repetition ON routine_suggestion_reads(recipe, day, minute, at);
    CREATE INDEX IF NOT EXISTS suggestion_read_expiry ON routine_suggestion_reads(at);
    CREATE INDEX IF NOT EXISTS suggestion_reads_by_account ON routine_suggestion_reads(account, service);
    CREATE TABLE IF NOT EXISTS routine_suggestion_starters (
      account TEXT NOT NULL,
      service TEXT NOT NULL,
      PRIMARY KEY (account, service)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS routine_suggestion_dismissals (key TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS routine_suggestion_days (
      account TEXT NOT NULL,
      day INTEGER NOT NULL,
      until INTEGER NOT NULL,
      PRIMARY KEY (account, day)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS suggestion_day_expiry ON routine_suggestion_days(until);
    CREATE TABLE IF NOT EXISTS routine_suggestion_offers (
      id TEXT PRIMARY KEY,
      session TEXT NOT NULL,
      bot TEXT NOT NULL,
      account TEXT NOT NULL,
      connection TEXT NOT NULL,
      call_seq INTEGER NOT NULL,
      service TEXT NOT NULL,
      kind TEXT NOT NULL,
      timezone TEXT NOT NULL,
      approval TEXT NOT NULL,
      route TEXT NOT NULL,
      dismissal TEXT NOT NULL,
      expires INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'open'
    ) STRICT;
    CREATE INDEX IF NOT EXISTS suggestion_offer_expiry ON routine_suggestion_offers(expires);
    CREATE INDEX IF NOT EXISTS suggestion_offers_by_account ON routine_suggestion_offers(account, service);
    CREATE INDEX IF NOT EXISTS timed_routines_by_google_prompt ON routines(substr(prompt, 1, 500))
      WHERE json_extract(schedule, '$.kind') != 'event'
        AND (prompt GLOB 'Summarize the open Google Tasks in list *' OR prompt GLOB 'Summarize today''s Google Calendar agenda in *');
    CREATE TABLE IF NOT EXISTS routine_read_bindings (
      routine_id TEXT PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
      match_key TEXT NOT NULL UNIQUE,
      binding TEXT
    ) STRICT;
  `);
}
