import { expect, test } from 'vitest';
import { createConnection, createDrafts } from '../src/state/connection';
import { withOldNames } from '../src/state/renamed';
import { fakeFetch, json, memoryVault, randomBytes } from './helpers';

const beforeRename = () => ({
  'orbit.connection': '{"url":"http://box:7718","token":"good"}',
  'orbit.unsent': '{"s1":{"turnId":"t1","text":"hello","problem":"offline"}}',
  'orbit.drafts': '{"s1":{"text":"half a thought"}}',
});
const open = (vault: ReturnType<typeof memoryVault>) =>
  createConnection({ vault: withOldNames(vault), fetch: fakeFetch(() => json({ status: 'ok' }), 'good').fetch, randomBytes });

test('a phone from before the rename keeps its login, its drafts and its unsent messages', async () => {
  const connection = open(memoryVault(beforeRename()));
  await connection.restore();
  expect(connection.store.get().current).toMatchObject({ status: 'connected', token: 'good' });
  await connection.unsent.restore();
  await connection.drafts.restore();
  expect(connection.unsent.store.get().byChat).toMatchObject({ s1: { text: 'hello' } });
  expect(connection.drafts.store.get().byChat).toMatchObject({ s1: { text: 'half a thought' } });
});

test('signing out leaves no login under either name', async () => {
  const vault = memoryVault(beforeRename());
  const connection = open(vault);
  await connection.restore();
  await connection.forget();
  expect(vault.saved).toEqual({});
});

test('a saved value moves once, and a new draft wins over the old one', async () => {
  const vault = memoryVault(beforeRename());
  const drafts = createDrafts(withOldNames(vault), '', 0);
  await drafts.restore();
  drafts.keep('s2', { text: 'new' });
  await drafts.flush();
  expect(vault.saved['orbit.drafts']).toBeUndefined();
  expect(JSON.parse(vault.saved['skydocked.drafts']!)).toMatchObject({ s1: { text: 'half a thought' }, s2: { text: 'new' } });
});

test('a phone that stops halfway keeps the new value, and removing it clears the old one too', async () => {
  const saved = memoryVault({ 'orbit.drafts': 'old' });
  const vault = withOldNames({ ...saved, remove: async () => Promise.reject(new Error('locked')) });
  await vault.write('skydocked.drafts', 'new');
  expect(saved.saved).toEqual({ 'orbit.drafts': 'old', 'skydocked.drafts': 'new' });
  expect(await vault.read('skydocked.drafts')).toBe('new');
  await expect(vault.remove('skydocked.drafts')).rejects.toThrow('locked');
  await withOldNames(saved).remove('skydocked.drafts');
  expect(saved.saved).toEqual({});
});

test('a failed write keeps the old value', async () => {
  const saved = memoryVault({ 'orbit.drafts': 'old' });
  const vault = withOldNames({ ...saved, write: async () => Promise.reject(new Error('full')) });
  await expect(vault.write('skydocked.drafts', 'new')).rejects.toThrow('full');
  expect(await vault.read('skydocked.drafts')).toBe('old');
});
