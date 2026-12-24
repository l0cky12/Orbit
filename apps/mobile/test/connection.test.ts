import { expect, test } from 'vitest';
import { createConnection, type Vault } from '../src/state/connection';
import { fakeFetch, json, randomBytes } from './helpers';

function memoryVault(saved: Record<string, string> = {}): Vault & { saved: Record<string, string> } {
  return {
    saved,
    read: async (key) => saved[key] ?? null,
    write: async (key, value) => void (saved[key] = value),
    remove: async (key) => void delete saved[key],
  };
}
const healthy = () => {
  const { fetch, sent } = fakeFetch(() => json({ status: 'ok' }), 'good');
  return { network: { fetch, randomBytes }, sent };
};

test('saves a connection that was checked, and restores it on the next start', async () => {
  const vault = memoryVault();
  const first = createConnection({ vault, ...healthy().network });
  await first.restore();
  expect(first.store.get().current.status).toBe('none');

  const checked = await first.check(' 100.101.102.103 ', ' good\n');
  if (!checked.ok) throw new Error(checked.problem);
  await first.connect(checked);

  const next = createConnection({ vault, ...healthy().network });
  await next.restore();
  expect(next.store.get().current).toMatchObject({ status: 'connected', token: 'good', client: { url: 'http://100.101.102.103:7718' } });
});

test('a failed check says why and saves nothing', async () => {
  const vault = memoryVault();
  const connection = createConnection({ vault, ...healthy().network });
  expect(await connection.check('box', 'bad')).toEqual({ ok: false, problem: expect.stringContaining('does not match') });
  expect(await connection.check('box', 'two words')).toEqual({ ok: false, problem: expect.stringContaining('one line') });
  expect(vault.saved).toEqual({});
});

test('never sends the token to an address that is not safe', async () => {
  const { network, sent } = healthy();
  await createConnection({ vault: memoryVault(), ...network }).check('http://example.com', 'good');
  expect(sent).toEqual([]);
});

test('forgets the token', async () => {
  const vault = memoryVault({ 'orbit.connection': '{"url":"http://box:7718","token":"good"}' });
  const connection = createConnection({ vault, ...healthy().network });
  await connection.restore();
  await connection.forget();
  expect(vault.saved).toEqual({});
  expect(connection.store.get().current.status).toBe('none');
});

test.each(['not json', '{"url":1}', '[]'])('starts without a connection when the saved one is damaged: %s', async (text) => {
  const connection = createConnection({ vault: memoryVault({ 'orbit.connection': text }), ...healthy().network });
  await connection.restore();
  expect(connection.store.get().current.status).toBe('none');
});
