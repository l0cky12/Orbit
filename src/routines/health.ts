import type { Db } from '../db.js';

type Incident = 'failing' | 'reconnect' | 'recovering';
export type RoutineHealth = {
  incident: Incident | null;
  checkedAt: string | null;
  blockedBy: string | null;
  skipped: number;
  through: number;
};

export function routineHealth(db: Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS routine_health (
      routine_id TEXT PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
      checked_at TEXT,
      failed INTEGER NOT NULL DEFAULT 0,
      incident TEXT CHECK (incident IN ('failing', 'reconnect', 'recovering')),
      blocked_by TEXT,
      skipped INTEGER NOT NULL DEFAULT 0,
      reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed BETWEEN 0 AND skipped)
    ) STRICT;
  `);
  return db.prepare<[string], RoutineHealth>(`
    SELECT incident, checked_at AS checkedAt, blocked_by AS blockedBy, skipped - reviewed AS skipped, skipped AS through
    FROM routine_health WHERE routine_id = ? AND (incident IS NOT NULL OR blocked_by IS NOT NULL OR skipped > reviewed)
  `);
}

// Store only the outcome. The provider's error can contain private account details.
export function failedCheck(db: Db, id: string, reconnect: boolean) {
  db.prepare(`
    INSERT INTO routine_health (routine_id, failed, incident) VALUES (?, 1, ?)
    ON CONFLICT (routine_id) DO UPDATE SET failed = 1, incident = CASE
      WHEN excluded.incident IS NOT NULL THEN excluded.incident
      WHEN failed OR incident IS NOT NULL THEN 'failing'
    END
  `).run(id, reconnect ? 'reconnect' : null);
}

export function successfulCheck(db: Db, id: string, at: string) {
  db.prepare(`
    INSERT INTO routine_health (routine_id, checked_at) VALUES (?, ?)
    ON CONFLICT (routine_id) DO UPDATE SET failed = 0, checked_at = excluded.checked_at,
      incident = CASE WHEN incident IN ('failing', 'reconnect') THEN 'recovering' END
  `).run(id, at);
}
