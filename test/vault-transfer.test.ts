import { randomUUID } from 'node:crypto';
import { describe, it } from 'vitest';
import { EncryptedFileKeychain } from '../src/keychain.js';
import { createLogger } from '../src/logger.js';
import { Secrets } from '../src/secrets.js';
import { openBackup, sealBackup } from '../src/vault/backup.js';
import type { Entry } from '../src/vault/entries.js';
import { VaultStore } from '../src/vault/vault-store.js';
import { makeHome } from './helpers.js';

function storeIn(home: string) {
  const secrets = new Secrets({});
  return new VaultStore({ home, secrets, logger: createLogger(secrets.redactDeep), openKeychain: async () => new EncryptedFileKeychain(home), isUnfinished: () => false });
}

describe('Vault transfer', () => {
  it('remembers a newer timestamp after a phone number changes back', async ({ expect }) => {
    const home = makeHome();
    const store = storeIn(home.path);
    const first = {
      id: randomUUID(), handle: 'LOCAL', lastUsed: { by: 'Scout', at: '2026-01-01T00:00:00.000Z' }, updatedAt: '2026-01-01T00:00:00.000Z',
      fields: { category: 'contact', fullName: 'Ana', email: 'ana@example.test', phone: 'A', shipping: null, billing: null },
    } satisfies Entry;
    const newest = { ...first, handle: 'REMOTE', lastUsed: null, updatedAt: '2026-01-03T00:00:00.000Z' };
    await store.restore([first]);
    await store.restore([newest]);
    await store.restore([{ ...first, fields: { ...first.fields, phone: 'B' }, updatedAt: '2026-01-02T00:00:00.000Z' }]);
    const reopened = storeIn(home.path);
    const expected = [{ ...first, updatedAt: newest.updatedAt }];
    expect(await reopened.entries()).toEqual(expected);
    expect(await reopened.restore([newest])).toEqual({ added: 0, updated: 0, unchanged: 1 });
    expect(await reopened.entries()).toEqual(expected);
  });

  it('preserves quoted line endings when importing CSV with mixed record separators', async ({ expect }) => {
    const home = makeHome();
    const store = storeIn(home.path);
    const password = 'first\r\nsecond\rthird\nfourth';
    const csv = `name,url,username,password\r\nShop,https://shop.test,ana,"${password}"\r\nShop,https://shop.test,bo,other\rShop,https://shop.test,cy,last\n`;
    expect(await store.import(csv, [0, 1, 2], [])).toEqual({ added: 3, updated: 0, unchanged: 0 });
    const entries = await storeIn(home.path).entries();
    expect(entries.map(({ fields }) => fields.category === 'login' && fields.password)).toEqual([password, 'other', 'last']);
  });

  it('exports only encrypted bundles within the restore limit', async ({ expect }) => {
    const entries = Array.from({ length: 267 }, (_, i): Entry => ({
      id: randomUUID(), handle: `KEY_${i}`, lastUsed: null, updatedAt: '2026-01-01T00:00:00.000Z',
      fields: { category: 'api_key', name: `KEY_${i}`, provider: null, value: '界'.repeat(60_000) },
    }));
    const passphrase = 'sample passphrase';
    await expect(sealBackup(entries, passphrase).then(() => undefined)).rejects.toThrow('restore limit');
    entries.pop();
    const bundle = await sealBackup(entries, passphrase);
    expect(bundle.length).toBeLessThanOrEqual(64_000_000);
    const store = storeIn(makeHome().path);
    await store.restore(await openBackup(bundle, passphrase));
    expect(await store.entries()).toEqual(entries);
  });
});
