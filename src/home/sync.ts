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
  // A single encrypted handoff per account, independent of automatic settings.
  // Never let a second publisher replace an uncollected copy.
  db.exec('CREATE TABLE IF NOT EXISTS home_history (account TEXT PRIMARY KEY, revision INTEGER NOT NULL, ciphertext TEXT) STRICT');
  const history = db.prepare<[string], { revision: number; ciphertext: string | null }>('SELECT revision, ciphertext FROM home_history WHERE account = ?');
  const store = db.prepare('INSERT OR REPLACE INTO home_history (account, revision, ciphertext) VALUES (?, ?, ?)');
  const readHistory = () => history.get(accountId) ?? { revision: 0, ciphertext: null };
  const History = z.strictObject({
    revision: z.int().nonnegative(),
    ciphertext: z.string().max(5_000_000).regex(/^-----BEGIN AGE ENCRYPTED FILE-----\n[A-Za-z0-9+/=\n]{160,}-----END AGE ENCRYPTED FILE-----\n$/).nullable(),
  });
  const transfer = db.transaction(({ revision, ciphertext }: z.infer<typeof History>) => {
    const current = readHistory();
    if (current.ciphertext === ciphertext) return current;
    if (revision !== current.revision || (current.ciphertext !== null && ciphertext !== null)) {
      throw new HttpError(409, 'Check the current chat copy before continuing.');
    }
    store.run(accountId, revision + 1, ciphertext);
    return { revision: revision + 1, ciphertext };
  });
  addRoutes(server, [
    ['GET', '/v1/home/sync/history', () => ok(readHistory())],
    ['PUT', '/v1/home/sync/history', async request => {
      const change = await request.body(History, 5_100_000);
      await request.canStoreText();
      return ok(transfer.immediate(change));
    }],
    ['GET', '/v1/home/sync', () => ok(read())],
    ['PUT', '/v1/home/sync', async request => {
      const snapshot = await request.body(Snapshot, 4096);
      await request.canStoreText();
      return ok(save.immediate(snapshot));
    }],
  ]);
}
