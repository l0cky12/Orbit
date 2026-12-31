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
  it.for(['123', '132', '213', '231', '312', '321'])('restores the newest phone number and timestamp in order %s', async (order, { expect }) => {
    const home = makeHome();
    const store = storeIn(home.path);
    const first = {
      id: randomUUID(), handle: 'LOCAL', lastUsed: { by: 'Scout', at: '2026-01-01T00:00:00.000Z' }, updatedAt: '2026-01-01T00:00:00.000Z',
      fields: { category: 'contact', fullName: 'Ana', email: 'ana@example.test', phone: 'A', shipping: null, billing: null },
    } satisfies Entry;
    const newest = { ...first, handle: 'REMOTE', lastUsed: null, updatedAt: '2026-01-03T00:00:00.000Z' };
    const middle = { ...first, fields: { ...first.fields, phone: 'B' }, updatedAt: '2026-01-02T00:00:00.000Z' };
    const versions = [first, middle, newest];
    for (const index of order) await store.restore([versions[Number(index) - 1]!]);
    const reopened = storeIn(home.path);
    const expected = [{ ...versions[Number(order[0]) - 1]!, fields: newest.fields, updatedAt: newest.updatedAt }];
    expect(await reopened.entries()).toEqual(expected);
    expect(await reopened.restore([newest])).toEqual({ added: 0, updated: 0, unchanged: 1 });
    expect(await reopened.entries()).toEqual(expected);
  });

  it.for(['\r\n', '\n', '\r'])('preserves quoted line endings after a CSV header ending in %j', async (ending, { expect }) => {
    const home = makeHome();
    const store = storeIn(home.path);
    const password = 'first\r\nsecond\rthird\nfourth';
    const csv = `name,url,username,password${ending}Shop,https://shop.test,ana,"${password}"\r\nShop,https://shop.test,bo,other\rShop,https://shop.test,cy,last\n`;
    expect(await store.import(csv, [0, 1, 2], [])).toEqual({ added: 3, updated: 0, unchanged: 0 });
    const entries = await storeIn(home.path).entries();
    expect(entries.map(({ fields }) => fields.category === 'login' && fields.password)).toEqual([password, 'other', 'last']);
  });

  it('opens a backup that Orbit made', async ({ expect }) => {
    const backup = '{"format":"orbit-vault","version":1,"kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"agCjTRxi7KtS5gxWVS5BGQ=="},"cipher":"aes-256-gcm","sealed":{"iv":"HpbiZt8Q27V4fRVf","tag":"cZoMb0jsUoYD15Dqke/gcQ==","data":"aizuL74vIK4tZ07RJUTognGDFnjwYFw7uHctl/YhIUYufajtm2xhAEIvyqMa6HjFkqS5tUbjmj+d2hhRwT3ZqaOoq4ZHoF37YTXMdMEGORDXoOER77J1xi9NAl+DOLD+wBA7OJ6yaGmXy5OPLWQpfDQ4XuQQAht++MFeXTSlFnU0UT/nAXPhDbPJYAQkDzBAPV5mxLYFlrgdrIdxrM8qVt7aDjJRmHY6m4XfHNUUYOCLzqKoUk5E3OLPkA0fvZuhDeKCvzmEtKvuDIU4rwcK4gw0BFStmIJqrlt+r6Oy"}}';
    expect((await openBackup(backup, 'a made-up phrase')).map(({ fields }) => fields)).toEqual([{ category: 'api_key', name: 'EXAMPLE', provider: null, value: 'made-up value' }]);
    await expect(openBackup(backup.replace('orbit-vault', 'skydocked-vault'), 'a made-up phrase')).rejects.toThrow('does not open the backup');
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
