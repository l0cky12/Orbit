import { expect, test, vi } from 'vitest';
import { DaemonClient, isUnsupported } from '../src/api/client';
import { vaultCalls, type Entry, type ImportRow } from '../src/vault/api';
import { chooseText, MAX_IMPORT_MB } from '../src/vault/device';
import { addressText, backupName, bodyOf, canSave, codeText, detailOf, draftOf, findEntries, importSummary, isChanged, isComplete, newDraft, savedText, typed, usedText, type Draft } from '../src/vault/entries';
import { createHomeVault, VaultLocked } from '../src/vault/home';
import { fakeFetch, json, randomBytes } from './helpers';

const pickFile = vi.hoisted(() => vi.fn());
vi.mock('expo-file-system', () => ({ File: { pickFileAsync: pickFile } }));

const common = { isWeak: false, lastUsed: null };
const home = { street: '1 Main St', street2: '', city: 'Springfield', region: 'IL', postalCode: '62701', country: 'US' };
const key: Entry = { ...common, id: 'k', category: 'api_key', title: 'OPENAI_API_KEY', provider: 'openai' };
const login: Entry = { ...common, id: 'l', category: 'login', title: 'GitHub', url: 'https://www.github.com/login', username: 'ana', hasTotp: true };
const contact: Entry = { ...common, id: 'c', category: 'contact', title: 'Ana Example', email: 'ana@example.com', phone: '', shipping: home, billing: { ...home } };
const card: Entry = { ...common, id: 'p', category: 'card', title: 'Visa ending in 4242', last4: '4242', cardholder: 'Ana Example', expiry: '08/29', billingZip: '62701' };
const all = [key, login, contact, card];

const withValues = (draft: Draft, values: Record<string, string>): Draft => ({ ...draft, values: { ...draft.values, ...values } });
const callsTo = (reply: Parameters<typeof fakeFetch>[0]) => {
  const { fetch, sent } = fakeFetch(reply);
  return { sent, vault: vaultCalls(new DaemonClient({ url: 'http://100.64.0.1:7718', token: 'secret', fetch, randomBytes })) };
};

test('drops anything the daemon should not have sent, so a secret cannot reach a screen', async () => {
  const { vault } = callsTo(() => json({ entries: [{ ...login, password: 'dummy-pass' }], presets: [{ id: 'openai', label: 'OpenAI', keyName: 'OPENAI_API_KEY', keysPage: 'https://platform.openai.com' }] }));
  const { entries } = await vault.list();
  expect(entries).toEqual([login]);
});

test('sends each change to its own path', async () => {
  const { vault, sent } = callsTo(({ url }) => json(url.endsWith('/backup') ? { bundle: 'b' } : url.endsWith('/test') ? { result: 'works', message: 'ok' } : url.endsWith('/code') ? { code: '123456', secondsLeft: 9, period: 30 } : url.endsWith('/preview') ? { source: 'env', rows: [] } : { added: 1, updated: 0, unchanged: 0 }));
  await vault.add({ category: 'api_key' });
  await vault.change('a/b', { title: 'x' });
  await vault.remove('k');
  expect(await vault.test('k')).toEqual({ result: 'works', message: 'ok' });
  expect((await vault.code('l')).code).toBe('123456');
  await vault.preview('A=b');
  await vault.import('A=b', [0, 2], [2]);
  expect(await vault.backup('a passphrase')).toBe('b');
  await vault.restore('b', 'a passphrase');
  expect(sent.map(({ method, url, body }) => [method, new URL(url).pathname, body])).toEqual([
    ['POST', '/v1/vault/entries', { category: 'api_key' }],
    ['PATCH', '/v1/vault/entries/a%2Fb', { title: 'x' }],
    ['DELETE', '/v1/vault/entries/k', undefined],
    ['POST', '/v1/vault/entries/k/test', {}],
    ['GET', '/v1/vault/entries/l/code', undefined],
    ['POST', '/v1/vault/import/preview', { text: 'A=b' }],
    ['POST', '/v1/vault/import', { text: 'A=b', rows: [0, 2], replace: [2] }],
    ['POST', '/v1/vault/backup', { passphrase: 'a passphrase' }],
    ['POST', '/v1/vault/restore', { bundle: 'b', passphrase: 'a passphrase' }],
  ]);
});

test('a Skydocked without the Vault is recognized', async () => {
  const { vault } = callsTo(() => json({ error: 'there is no such endpoint' }, 404));
  expect(isUnsupported(await vault.list().catch((error: unknown) => error))).toBe(true);
});

test('says who used an entry last', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  expect(usedText(key, now)).toBe('Not used yet');
  expect(usedText({ ...key, lastUsed: { by: 'Scout', at: '2026-12-26T11:58:00.000Z' } }, now)).toBe('Last used by Scout · 2 min ago');
});

test('describes and finds entries', () => {
  expect(all.map((entry) => detailOf(entry, new Map([['openai', 'OpenAI']])))).toEqual(['OpenAI', 'ana · github.com', 'ana@example.com', 'Ana Example · expires 08/29 · ZIP 62701']);
  expect(findEntries(all, 'ANA github').map(({ id }) => id)).toEqual(['l']);
  expect(findEntries(all, 'springfield').map(({ id }) => id)).toEqual(['c']);
  expect(findEntries(all, ' ')).toHaveLength(4);
  expect(addressText(home)).toBe('1 Main St, Springfield, IL 62701, US');
});

test('a new entry sends what was typed, and needs its secret', () => {
  const draft = newDraft('api_key', { id: 'openai', keyName: 'OPENAI_API_KEY' });
  expect(isComplete(draft, true)).toBe(false);
  const filled = withValues(draft, { value: 'sk-dummy' });
  expect(isComplete(filled, true)).toBe(true);
  expect(bodyOf(filled, true)).toEqual({ category: 'api_key', name: 'OPENAI_API_KEY', value: 'sk-dummy', provider: 'openai' });
  expect(bodyOf(withValues(newDraft('login'), { title: ' Shop ', password: ' spaced ' }), true)).toEqual({ category: 'login', title: 'Shop', url: '', username: '', password: ' spaced ' });
});

test('an edit starts without secrets and leaves out the ones that were not typed', () => {
  for (const entry of all) {
    const draft = draftOf(entry);
    expect(isChanged(draft, draftOf(entry))).toBe(false);
    expect(isComplete(draft, false)).toBe(true);
    expect(Object.keys(bodyOf(draft, false))).not.toEqual(expect.arrayContaining(['category']));
    for (const secret of ['value', 'password', 'totp', 'number']) expect(bodyOf(draft, false)).not.toHaveProperty(secret);
  }
  expect(bodyOf(withValues(draftOf(login), { password: 'new-pass' }), false)).toMatchObject({ title: 'GitHub', password: 'new-pass' });
  expect(bodyOf({ ...draftOf(login), dropsTotp: true }, false)).toMatchObject({ totp: null });
});

test('an email edit preserves addresses with the same display text but different fields', () => {
  for (const extra of ['Suite 2', 'Étage 3', 'Unit A, Building B']) {
    const split = { ...home, street: '10 Main', street2: extra };
    const single = { ...home, street: '10 Main, ' + extra, street2: '' };
    for (const [shipping, billing] of [[split, single], [single, split]] as const) {
      const draft = draftOf({ ...contact, shipping, billing });
      expect(draft.isBillingSame).toBe(false);
      expect(bodyOf(withValues(draft, { email: 'changed@example.com' }), false)).toMatchObject({ shipping, billing, email: 'changed@example.com' });
    }
  }
});

test('a billing address can follow the shipping address, and an empty address is none', () => {
  const draft = draftOf(contact);
  expect(draft.isBillingSame).toBe(true);
  expect(bodyOf(withValues(draft, { 'shipping.city': 'Shelbyville' }), false)).toMatchObject({ shipping: { city: 'Shelbyville' }, billing: { city: 'Shelbyville' } });
  expect(bodyOf({ ...draft, isBillingSame: false }, false)).toMatchObject({ billing: { city: 'Springfield' } });
  expect(bodyOf(withValues(newDraft('contact'), { fullName: 'Bo' }), true)).toMatchObject({ fullName: 'Bo', shipping: null, billing: null });
  expect(draftOf({ ...contact, billing: null }).isBillingSame).toBe(false);
});

test('formats a card as it is typed, and lets the slash be deleted', () => {
  expect(typed('number', '42424242-42424242', '')).toBe('4242 4242 4242 4242');
  expect(typed('expiry', '08', '0')).toBe('08/');
  expect(typed('expiry', '08', '08/')).toBe('08');
  expect(typed('expiry', '0829', '08/')).toBe('08/29');
  expect(typed('title', ' a ', '')).toBe(' a ');
  expect(codeText('123456')).toBe('123 456');
  expect(codeText('12345678')).toBe('12345678');
});

test('sums up an import and a restore', () => {
  const row = (index: number, status: ImportRow['status']): ImportRow => ({ index, title: 'x', detail: '', status, note: '', isSuggested: false });
  const rows = [row(0, 'new'), row(1, 'new'), row(2, 'duplicate'), row(3, 'skipped')];
  expect(importSummary(rows)).toBe('2 new · 1 already saved · 1 skipped');
  expect(rows.filter(canSave)).toHaveLength(2);
  expect(savedText({ added: 2, updated: 0, unchanged: 1 })).toBe('2 added, 1 already there.');
  expect(savedText({ added: 0, updated: 0, unchanged: 0 })).toBe('Nothing to add.');
  expect(backupName(new Date(2026, 11, 26, 9, 5, 7))).toBe('skydocked-vault-2026-12-26-090507.json');
});

test.for<[string, { size: number; text: () => Promise<string> }, unknown]>([
  ['is read', { size: 10, text: async () => 'A=1' }, { name: 'x.env', text: 'A=1' }],
  ['is too large', { size: 9_000_000, text: async () => 'A=1' }, { name: 'x.env', problem: 'This file is larger than 8 MB.' }],
  ['cannot be read', { size: 10, text: () => Promise.reject(new Error('gone')) }, null],
])('the copy of a chosen file is deleted when it %s', async ([, file, expected]) => {
  const remove = vi.fn();
  pickFile.mockResolvedValue({ result: { name: 'x.env', delete: remove, ...file } });
  expect(await chooseText(MAX_IMPORT_MB).catch(() => null)).toEqual(expected);
  expect(remove).toHaveBeenCalledOnce();
});

/** Answers like a Home whose Vault has the passphrase "right passphrase". */
function homeVault() {
  let open: string | null = null;
  let count = 0;
  const { fetch, sent } = fakeFetch(({ body }) => {
    const { input } = body as { input: { action: string; passphrase?: string; session?: string } };
    if (input.action === 'status') return json({ initialized: true });
    if (input.action === 'unlock') return input.passphrase === 'right passphrase' ? json({ session: (open = `s${++count}`) }) : json({ error: 'locked' }, 403);
    if (input.session !== open) return json({ error: 'locked' }, 403);
    if (input.action === 'lock') open = null;
    return json(input.action === 'list' ? { entries: [login], presets: [] } : {});
  });
  const account = { id: 'one', email: 'one@example.com' };
  const vault = createHomeVault(new DaemonClient({ url: 'https://home.example.com', token: 'secret', account, fetch, randomBytes }), 'phone');
  return { vault, sent, expire: () => void (open = null) };
}
const failure = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);

test('a Home Vault opens with its passphrase and closes again', async () => {
  const { vault, sent, expire } = homeVault();
  expect(await failure(vault.calls.list())).toMatchObject({ isNew: false });
  expect(await failure(vault.unlock('wrong passphrase'))).toMatchObject({ message: 'That passphrase did not open the Vault.' });
  await vault.unlock('right passphrase');
  expect((await vault.calls.list()).entries).toEqual([login]);
  await vault.calls.change('l', { title: 'x' });
  expect(sent.at(-1)?.body).toEqual({ client: 'phone', input: { action: 'update', session: 's1', id: 'l', change: { title: 'x' } } });
  expire();
  expect(await failure(vault.calls.remove('l'))).toBeInstanceOf(VaultLocked);
  await vault.unlock('right passphrase');
  await vault.lock();
  expect(await failure(vault.calls.list())).toBeInstanceOf(VaultLocked);
});
