import type { Server } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Db } from '../db.js';
import { addRoutes, HttpError, ok } from '../http.js';

// This is a wire format, not the desktop settings document. No free-form strings,
// file names, credentials, permission grants, automation or executable fields.
const Appearance = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']),
  density: z.enum(['cozy', 'compact']),
  accent: z.enum(['Bot color', 'Red', 'Orange', 'Amber', 'Green', 'Teal', 'Blue', 'Purple', 'Pink']),
  spelling: z.boolean(),
  wordWrap: z.boolean(),
  modifierSend: z.boolean(),
});
const Snapshot = z.strictObject({ revision: z.int().nonnegative(), appearance: Appearance.nullable() });
type Snapshot = z.infer<typeof Snapshot>;

export function addSyncRoutes(server: Server, db: Db, accountId: string) {
  db.exec('CREATE TABLE IF NOT EXISTS home_sync (account TEXT PRIMARY KEY, snapshot TEXT NOT NULL) STRICT');
  const get = db.prepare<[string], { snapshot: string }>('SELECT snapshot FROM home_sync WHERE account = ?');
  const put = db.prepare('INSERT OR REPLACE INTO home_sync (account, snapshot) VALUES (?, ?)');
  function read(): Snapshot {
    const row = get.get(accountId);
    return row ? Snapshot.parse(JSON.parse(row.snapshot)) : { revision: 0, appearance: null };
  }
  const save = db.transaction(({ revision, appearance }: Snapshot) => {
    const current = read();
    if (isDeepStrictEqual(current.appearance, appearance)) return current;
    if (revision !== current.revision) throw new HttpError(409, 'Settings changed on another device. Refresh and compare them.');
    // Clearing retains the revision so an offline writer cannot recreate stale settings.
    const next = { revision: revision + 1, appearance };
    put.run(accountId, JSON.stringify(next));
    return next;
  });
  addRoutes(server, [
    ['GET', '/v1/home/sync', () => ok(read())],
    ['PUT', '/v1/home/sync', async request => {
      const snapshot = await request.body(Snapshot, 4096);
      await request.canStoreText();
      return ok(save.immediate(snapshot));
    }],
  ]);
}
