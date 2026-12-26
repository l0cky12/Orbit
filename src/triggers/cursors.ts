import type { z } from 'zod';
import type { Db } from '../db.js';

/** Where the poller of a trigger goes on reading. A new or resumed trigger has no saved place. */
export function savedCursor<T>(db: Db, routineId: string, schema: z.ZodType<T>): T | null {
  const row = db.prepare<[string], { cursor: string }>('SELECT cursor FROM trigger_polls WHERE routine_id = ?').get(routineId);
  return row ? schema.parse(JSON.parse(row.cursor)) : null;
}

export const saveCursor = (db: Db, routineId: string, cursor: unknown) =>
  void db.prepare('INSERT OR REPLACE INTO trigger_polls (routine_id, cursor) VALUES (?, ?)').run(routineId, JSON.stringify(cursor));

export const forgetCursor = (db: Db, routineId: string) => void db.prepare('DELETE FROM trigger_polls WHERE routine_id = ?').run(routineId);
