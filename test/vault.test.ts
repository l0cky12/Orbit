import fs, { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { FakeProvider } from '../src/fake.js';
import { openBackup } from '../src/vault/backup.js';
import type { EntryView } from '../src/vault/entries.js';
import type { ImportRow } from '../src/vault/imports.js';
import type { TotpCode } from '../src/vault/totp.js';
import type { Saved } from '../src/vault/vault-store.js';
import { runEverything, call, everythingServer, expectPrivateFile, makeHome, onFileFinished, Session, spawnDaemon, startInProcess, until, type Home } from './helpers.js';

const KEY = 'sk-dummy-4f9a81c27be0';
const PASSWORD = 'Dummy-Pa55/word+tail';
const TOTP_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const CARD = '4242424242424242';
const PASSPHRASE = 'correct horse battery';
const SECRETS = [KEY, PASSWORD, TOTP_KEY, CARD, '4242 4242 4242 4242', PASSPHRASE];

const API_KEY = { category: 'api_key', name: 'OPENAI_API_KEY', value: KEY, provider: 'openai' };
const LOGIN = { category: 'login', title: 'GitHub', url: 'https://github.com/login', username: 'ana', password: PASSWORD, totp: TOTP_KEY };
const ADDRESS = { street: '1 Main St', street2: '', city: 'Springfield', region: 'IL', postalCode: '62701', country: 'US' };
const CONTACT = { category: 'contact', fullName: 'Ana Example', email: 'ana@example.com', phone: '+1 555 0100', shipping: ADDRESS, billing: null };
const PAYMENT_CARD = { category: 'card', cardholder: 'Ana Example', number: '4242 4242 4242 4242', expiry: '08/29', billingZip: '62701' };
const ALL = [API_KEY, LOGIN, CONTACT, PAYMENT_CARD];

const add = async (api: ApiClient, entry: object) => (await api.call<{ entry: EntryView }>('POST', '/v1/vault/entries', entry)).entry;
const list = async (api: ApiClient) => (await api.call<{ entries: EntryView[] }>('GET', '/v1/vault')).entries;
const edit = async (api: ApiClient, id: string, change: object) => (await api.call<{ entry: EntryView }>('PATCH', `/v1/vault/entries/${id}`, change)).entry;
const preview = async (api: ApiClient, text: string) => api.call<{ source: string; rows: ImportRow[] }>('POST', '/v1/vault/import/preview', { text });
const importAll = async (api: ApiClient, text: string) => {
  const { rows } = await preview(api, text);
  return api.call<Saved>('POST', '/v1/vault/import', { text, rows: rows.filter(({ isSuggested }) => isSuggested).map(({ index }) => index), replace: [] });
};
const backup = async (api: ApiClient) => (await api.call<{ bundle: string }>('POST', '/v1/vault/backup', { passphrase: PASSPHRASE })).bundle;
const savedFields = async (api: ApiClient) => (await openBackup(await backup(api), PASSPHRASE)).map(({ fields }) => fields);
const restore = (api: ApiClient, bundle: string, passphrase = PASSPHRASE) => api.call<Saved>('POST', '/v1/vault/restore', { bundle, passphrase });

const everything = { mcpServers: { everything: { command: process.execPath, args: [everythingServer], safeTools: ['echo'] } } };
const echo = (message: string) => call('mcp__everything__echo', { message });

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((file) => file.isFile())
    .map((file) => readFileSync(join(file.parentPath, file.name), 'latin1'));

describe.concurrent('vault entries', () => {
  it('adds, lists, edits and deletes an entry of every category, and never answers with a secret', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const answers: unknown[] = [];
    for (const entry of ALL) answers.push(await add(api, entry));
    const entries = await list(api);
    answers.push(entries);
    expect(entries).toMatchObject([
      { category: 'contact', title: 'Ana Example', email: 'ana@example.com', phone: '+1 555 0100', shipping: ADDRESS, billing: null },
      { category: 'login', title: 'GitHub', url: 'https://github.com/login', username: 'ana', hasTotp: true },
      { category: 'api_key', title: 'OPENAI_API_KEY', provider: 'openai' },
      { category: 'card', title: 'Visa ending in 4242', last4: '4242', cardholder: 'Ana Example', expiry: '08/29', billingZip: '62701' },
    ]);
    const id = (category: string) => entries.find((entry) => entry.category === category)?.id ?? '';
    answers.push(await edit(api, id('api_key'), { value: `${KEY}-rotated` }));
    answers.push(await edit(api, id('login'), { username: 'bo', totp: null }));
    answers.push(await edit(api, id('contact'), { phone: '', billing: ADDRESS }));
    answers.push(await edit(api, id('card'), { expiry: '01/31' }));
    expect(await list(api)).toMatchObject([{ phone: '', shipping: ADDRESS, billing: ADDRESS }, { title: 'GitHub', username: 'bo', hasTotp: false }, { title: 'OPENAI_API_KEY' }, { last4: '4242', expiry: '01/31' }]);
    for (const secret of SECRETS) expect(JSON.stringify(answers)).not.toContain(secret);

    for (const entry of entries) await api.call('DELETE', `/v1/vault/entries/${entry.id}`);
    expect(await list(api)).toEqual([]);
    await expect(api.call('DELETE', `/v1/vault/entries/${id('card')}`)).rejects.toThrow('404');
  });

  it('refuses a second entry for the same thing, a wrong card number and a wrong 2FA key, without repeating what was typed', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, API_KEY);
    await expect(add(api, API_KEY)).rejects.toThrow('OPENAI_API_KEY is already in the Vault');
    const wrong = [{ ...PAYMENT_CARD, number: '4242424242424241' }, { ...LOGIN, totp: 'not a key 0189' }, { ...LOGIN, pasword: PASSWORD }];
    for (const entry of wrong) {
      const problem = await add(api, entry).then(String, String);
      expect(problem).toMatch(/400/);
      expect(problem).not.toMatch(/4242424242424241|0189|Dummy-Pa55/);
    }
    expect(await list(api)).toHaveLength(1);
  });

  it('keeps entries after a restart, in a file that only the owner can read and that holds no secret', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    for (const entry of ALL) await add(first.api, entry);
    await first.daemon.stop();
    expectPrivateFile(join(home.path, 'vault.enc'));
    for (const secret of [...SECRETS, 'ana@example.com']) expect(filesIn(home.path).some((text) => text.includes(secret))).toBe(false);
    const again = await startInProcess(home);
    expect(await list(again.api)).toHaveLength(4);
  });

  it('reserves each login handle after a rename without exposing the previous title to Bots', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { id } = await add(api, LOGIN);
    await add(api, { ...LOGIN, username: 'bo' });
    await edit(api, id, { title: 'Work account' });
    const session = await Session.create(api);
    await session.send(call('vault_list', {}));
    const [{ output } = { output: '' }] = await session.results();
    expect(output.split('\n').map((line) => JSON.parse(line) as unknown)).toEqual(Array(2).fill({ kind: 'website login', hostname: 'github.com' }));
    await expect(add(api, { ...API_KEY, name: 'GITHUB_PASSWORD' })).rejects.toThrow('already uses the name GITHUB_PASSWORD');
    await expect(add(api, { ...API_KEY, name: 'GITHUB_2_PASSWORD' })).rejects.toThrow('already uses the name GITHUB_2_PASSWORD');
  });

  it('never gives one name to two entries, also after a 2FA key is added later', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { id } = await add(api, { ...LOGIN, totp: null });
    await expect(add(api, { category: 'api_key', name: 'GITHUB_TOTP', value: KEY })).rejects.toThrow('already uses the name GITHUB_TOTP');
    await edit(api, id, { totp: TOTP_KEY });
    await add(api, { category: 'api_key', name: 'SHOP_TOTP', value: KEY });
    await add(api, { ...LOGIN, title: 'Shop', url: 'https://shop.example', totp: null });
    const session = await Session.create(api);
    await session.send(call('vault_list', { query: 'shop.example' }));
    expect((await session.results())[0]?.output).toBe(JSON.stringify({ kind: 'website login', hostname: 'shop.example' }));
    await expect(add(api, { ...API_KEY, name: 'SHOP_2_PASSWORD' })).rejects.toThrow('already uses the name SHOP_2_PASSWORD');
  });

  it('says which secrets are too short or too common to hide, and does not hide them in chats', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, { category: 'api_key', name: 'NODE_ENV', value: 'production' });
    await add(api, { ...LOGIN, password: 'completed', totp: null });
    await add(api, API_KEY);
    expect((await list(api)).map(({ title, isWeak }) => [title, isWeak])).toEqual([['GitHub', true], ['NODE_ENV', true], ['OPENAI_API_KEY', false]]);
    const session = await Session.create(api);
    expect(await session.send('the production build')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    expect(JSON.stringify(await session.events())).toContain('the production build');
  });
});

describe.concurrent('local Vault isolation', () => {
  it('keeps the lock after restart without preventing ordinary chats or exposing website logins', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    const login = await add(first.api, LOGIN);
    await first.api.call('PUT', '/v1/browser/logins/example.org', { username: 'ana', password: PASSWORD });
    await first.api.call('PUT', '/v1/vault/lock', { locked: true });
    expect(await first.api.call('GET', '/v1/vault')).toMatchObject({ locked: true, entries: [] });
    await first.daemon.stop();

    const { api } = await startInProcess(home);
    expect(await api.call('GET', '/v1/vault')).toMatchObject({ locked: true, entries: [] });
    await expect(api.call('GET', '/v1/browser/logins')).rejects.toThrow(/locked/);
    await expect(api.call('GET', `/v1/vault/entries/${login.id}/code`)).rejects.toThrow(/locked/);
    await expect(backup(api)).rejects.toThrow(/locked/);
    await expect(edit(api, login.id, { title: 'changed' })).rejects.toThrow(/locked/);
    await expect(add(api, API_KEY)).rejects.toThrow(/locked/);
    const session = await Session.create(api);
    expect(await session.send('hello')).toMatchObject({ lastTurn: { status: 'completed' } });
    await session.send(call('vault_list', {}));
    expect(await session.results()).toMatchObject([{ status: 'error', output: expect.stringContaining('locked') }]);
    await api.call('PUT', '/v1/vault/lock', { locked: false });
    expect(await list(api)).toEqual([login]);
    expect(await api.call('GET', '/v1/browser/logins')).toMatchObject({ logins: [{ site: 'example.org' }] });
  });

  it('keeps access paused if unlock cannot verify the stored Vault, and retries after repair', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const entry = await add(api, LOGIN);
    const path = join(home.path, 'vault.enc');
    const original = readFileSync(path);
    const lock = (locked: boolean) => api.call('PUT', '/v1/vault/lock', { locked });
    await Promise.all([lock(true), lock(true)]);
    expectPrivateFile(join(home.path, 'vault.locked'));
    writeFileSync(path, 'incomplete');
    await expect(lock(false)).rejects.toThrow(/damaged/);
    expect(await api.call('GET', '/v1/vault')).toMatchObject({ locked: true, entries: [] });
    expect(readFileSync(path, 'utf8')).toBe('incomplete');
    writeFileSync(path, original);
    await lock(false);
    expect(await list(api)).toEqual([entry]);
  });

  it('never sends a Vault value to a file, even with Run everything and user approval', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await add(api, API_KEY);
    await runEverything(api);
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'secret.txt', content: '{{secret:OPENAI_API_KEY}}' }));
    await session.approveAll();
    expect(home.read('secret.txt')).toBeNull();
    expect(await session.results()).toMatchObject([{ status: 'denied', output: expect.stringContaining('Vault') }]);
  });
});

describe.concurrent('Bots and the vault', () => {
  it('refuses to send a newly saved key to a safe MCP tool and records no use', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(everything));
    const { id } = await api.call<{ id: string }>('POST', '/v1/sessions', { title: 'Scout' });
    const session = new Session(api, id);
    await session.send('hello');
    await add(api, API_KEY);
    expect((await list(api))[0]?.lastUsed).toBeNull();
    await runEverything(api);
    const view = await session.send(echo('key {{secret:OPENAI_API_KEY}}'));
    expect(view).toMatchObject({ status: 'idle', approvals: [], lastTurn: { status: 'completed' } });
    expect(await session.results()).toMatchObject([{ status: 'denied' }]);
    expect((await session.events()).some(({ kind }) => kind === 'tool_started')).toBe(false);
    expect((await list(api))[0]?.lastUsed).toBeNull();
  });

  it('keeps password, 2FA code and payment card out of file tools', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await runEverything(api);
    const login = await add(api, LOGIN);
    await add(api, PAYMENT_CARD);
    const names = ['GITHUB_USERNAME', 'GITHUB_PASSWORD', 'GITHUB_TOTP', 'CARD_4242_NUMBER', 'CARD_4242_EXPIRY', 'CARD_4242_ZIP'];
    const session = await Session.create(api);
    const code = () => api.call<TotpCode>('GET', `/v1/vault/entries/${login.id}/code`);
    expect((await code()).code).toMatch(/^\d{6}$/);
    expect((await session.send(call('write_file', { path: 'form.txt', content: names.map((name) => `{{secret:${name}}}`).join('|') }))).approvals).toHaveLength(0);
    expect(await session.results()).toMatchObject([{ status: 'denied' }]);
    expect(home.read('form.txt')).toBeNull();
  });

  it('keeps a 2FA code and a short password out of MCP inputs', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(everything));
    await add(api, { ...LOGIN, password: 'tiny1' });
    const session = await Session.create(api);
    await session.send(echo('{{secret:GITHUB_USERNAME}} {{secret:GITHUB_PASSWORD}} {{secret:GITHUB_TOTP}}'));
    await session.approveAll();
    expect(await session.results()).toMatchObject([{ status: 'error', output: expect.stringContaining('there is no secret named') }]);
    expect((await session.events()).some(({ kind }) => kind === 'tool_started')).toBe(false);
  });

  it.for(['Hunter2.Dummy99', 'tangerine-walrus-copper-lantern', 'ana@dummy.example', '0123456789'])('hides a key that looks like a setting, typed or moved: %s', async (value, { expect }) => {
    const home = makeHome(everything, { MOVED_KEY: value });
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    await until('the move', async () => (await list(api)).length === 1);
    await add(api, { category: 'api_key', name: 'TYPED_KEY', value: `${value}-2` });
    const session = await Session.create(api);
    await session.send(echo('{{secret:MOVED_KEY}} {{secret:TYPED_KEY}}'));
    await session.approveAll();
    await session.send(`I typed ${value}`);
    expect(await list(api)).toMatchObject([{ isWeak: false }, { isWeak: false }]);
    for (const text of [JSON.stringify(await session.events()), JSON.stringify(provider.requests), ...filesIn(home.path)]) expect(text).not.toContain(value);
  });

  it('exposes only validated login hostnames to Bots and keeps the original URL in Settings', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const url = 'https://privateUser:privatePass@Accounts.Example:8443/reset/privatePath?token=privateQuery#privateFragment';
    const login = await add(api, { ...LOGIN, url, title: url });
    await add(api, { ...LOGIN, title: 'Bad URL', url: 'https://broken host/privateBad' });
    await add(api, { ...LOGIN, title: 'Local', url: 'file://privateLocal.example/privateFile' });
    await add(api, { ...LOGIN, title: 'Other', url: 'privateScheme.example://untrusted.example/privateFile' });
    await add(api, { ...LOGIN, title: 'Shop', url: 'shop.example/privateBare' });
    await importAll(api, 'name,url,username,password\n,,privateAlias,dummy-password\n');
    const session = await Session.create(api);
    await session.send(call('vault_list', {}));
    const output = (await session.results())[0]?.output ?? '';
    expect(output).toContain('"hostname":"accounts.example"');
    expect(output).toContain('"hostname":"shop.example"');
    expect(output).not.toContain('8443');
    await session.send(call('vault_list', { query: '8443' }));
    expect((await session.results())[1]?.output).toBe('nothing in the Vault matches');
    const visible = JSON.stringify([provider.requests, await session.events()]);
    expect(visible).not.toMatch(/private(User|Pass|Path|Query|Fragment|Bad|Local|File|Bare|Alias|Scheme)/i);
    expect((await list(api)).find(({ id }) => id === login.id)).toMatchObject({ url, title: url });
  });

  it('never sends imported login titles or historical handles to a Bot after edits and restart', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await importAll(first.api, [
      'name,url,username,password',
      ',file://legacyHost.example/path,ana,synthetic-import-1',
      ',,legacyUser,synthetic-import-2',
      'Work 12345,https://work.example/,bo,synthetic-import-3',
    ].join('\n'));
    const saved = await list(first.api);
    expect(saved.map(({ title }) => title.toLowerCase()).sort()).toEqual(['legacyhost.example', 'legacyuser', 'work 12345']);
    for (const entry of saved) {
      if (entry.title === 'legacyUser') await edit(first.api, entry.id, { username: 'new-user' });
      if (entry.title === 'Work 12345') await edit(first.api, entry.id, { title: 'Work' });
    }
    const updated = await list(first.api);
    await first.daemon.stop();
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const session = await Session.create(api);
    await session.send(call('vault_list', {}));
    await session.send('Masks for synthetic-import-1 synthetic-import-2 synthetic-import-3');
    const visible = JSON.stringify([provider.requests, await session.events()]);
    expect(visible).not.toMatch(/legacyhost|legacyuser|work[ _]12345|synthetic-import-/i);
    expect((await session.results())[0]?.output).toContain('work.example');
    expect(await list(api)).toEqual(updated);
  });

  it('lists entries for a Bot with field names and no secret, and finds one by its words', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    for (const entry of ALL) await add(api, entry);
    const session = await Session.create(api);
    await session.send(call('vault_list', {}));
    await session.send(call('vault_list', { query: 'springfield' }));
    const [all, found] = await session.results();
    expect(all?.output.split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([
      { kind: 'API key', name: 'OPENAI_API_KEY', use: ['{{secret:OPENAI_API_KEY}}'] },
      { kind: 'website login', hostname: 'github.com' },
      { kind: 'contact', fullName: 'Ana Example', email: 'ana@example.com', phone: '+1 555 0100', shipping: ADDRESS, billing: null },
      { kind: 'payment card', title: 'Visa ending in 4242', cardholder: 'Ana Example', use: ['{{secret:CARD_4242_NUMBER}}', '{{secret:CARD_4242_EXPIRY}}', '{{secret:CARD_4242_ZIP}}'] },
    ]);
    expect(found?.output).toContain('Ana Example');
    expect(found?.output.split('\n')).toHaveLength(1);
  });

  it('keeps every secret out of the model, the database, the API and the logs', async ({ expect }) => {
    const home = makeHome(everything);
    const daemon = await spawnDaemon(home);
    const { api } = daemon;
    for (const entry of ALL) await add(api, entry);
    const env = `EXTRA_TOKEN=${KEY}-extra\n`;
    const csv = `name,url,username,password\nShop,https://shop.example,ana,${PASSWORD}-shop\n`;
    const answers: unknown[] = [await preview(api, env), await importAll(api, env), await preview(api, csv), await importAll(api, csv)];
    const session = await Session.create(api);
    await session.send(echo(`{{secret:OPENAI_API_KEY}} {{secret:GITHUB_PASSWORD}} {{secret:CARD_4242_NUMBER}} {{secret:EXTRA_TOKEN}} {{secret:SHOP_PASSWORD}}`));
    await session.approveAll();
    await session.send(`my card is 4242 4242 4242 4242 and my password is ${PASSWORD}`);
    await session.send(call('vault_list', {}));
    const bundle = await backup(api);
    answers.push(bundle, await restore(api, bundle), await restore(api, bundle, 'a wrong passphrase').catch(String), await list(api), await session.events(), await session.view(), await api.call('GET', '/v1/tools'));
    expect((await session.results())[0]?.status).toBe('denied');
    await daemon.kill('SIGTERM');
    for (const secret of SECRETS) for (const text of [JSON.stringify(answers), daemon.log.join('\n'), ...filesIn(home.path)]) expect(text).not.toContain(secret);
  });

  it('sends the model only names', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(everything), provider);
    for (const entry of ALL) await add(api, entry);
    const session = await Session.create(api);
    await session.send(echo('{{secret:OPENAI_API_KEY}}'));
    await session.approveAll();
    await session.send(call('vault_list', {}));
    const seen = JSON.stringify(provider.requests);
    expect(seen).toContain('OPENAI_API_KEY');
    expect(seen).not.toContain('GITHUB_PASSWORD');
    for (const secret of SECRETS) expect(seen).not.toContain(secret);
  });

  it('runs no turn while it cannot read the vault, and says how to fix it', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await add(first.api, API_KEY);
    const earlier = await Session.create(first.api);
    await first.daemon.stop();
    writeFileSync(join(home.path, 'vault.enc'), '{"version":1}');
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const session = new Session(api, earlier.id);
    const before = await session.events();
    await expect(session.send('hello')).rejects.toThrow(/503: .*can't open .*vault\.enc/);
    await expect(Session.create(api)).rejects.toThrow(/503/);
    expect(await session.events()).toEqual(before);
    expect(provider.requests).toEqual([]);
    await expect(add(api, LOGIN)).rejects.toThrow('503');
    expect(readFileSync(join(home.path, 'vault.enc'), 'utf8')).toBe('{"version":1}');
  });
});

describe.concurrent('secrets that were in secrets.json', () => {
  const OLD = { GITHUB_TOKEN: 'ghp_dummy_old_token_1', CUSTOM_THING: 'dummy-custom-value-2' };
  const inFile = (home: Home) => JSON.parse(readFileSync(join(home.path, 'secrets.json'), 'utf8')) as Record<string, string>;

  it('preserves moved API keys across restarts and keeps provider credentials separate', async ({ expect }) => {
    const home = makeHome(everything, { ...OLD, OPENAI_API_KEY: 'dummy-provider-key-3' });
    const first = await startInProcess(home);
    await until('the move', () => !('GITHUB_TOKEN' in inFile(home)));
    expect(inFile(home)).toEqual({});
    expect(await list(first.api)).toMatchObject([
      { category: 'api_key', title: 'CUSTOM_THING', provider: null },
      { category: 'api_key', title: 'GITHUB_TOKEN', provider: 'github' },
    ]);
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await savedFields(api)).toEqual(expect.arrayContaining(Object.entries(OLD).map(([name, value]) => expect.objectContaining({ name, value }))));
  });

  it('never puts an old value from the file over a key that was changed in the vault', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await add(first.api, { category: 'api_key', name: 'CUSTOM_THING', value: 'dummy-rotated-value-9' });
    await first.daemon.stop();
    writeFileSync(join(home.path, 'secrets.json'), JSON.stringify(OLD), { mode: 0o600 });
    const { api } = await startInProcess(home);
    await until('the move', () => !('GITHUB_TOKEN' in inFile(home)));
    expect(inFile(home)).toEqual({ CUSTOM_THING: OLD.CUSTOM_THING });
    expect(await savedFields(api)).toContainEqual(expect.objectContaining({ name: 'CUSTOM_THING', value: 'dummy-rotated-value-9' }));
  });

  it('gives a moved secret to an MCP server after a restart', async ({ expect }) => {
    const home = makeHome({ mcpServers: { everything: { ...everything.mcpServers.everything, env: { PASSED: '{{secret:CUSTOM_THING}}' } } } }, OLD);
    const first = await startInProcess(home);
    await until('the move', () => !('CUSTOM_THING' in inFile(home)));
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    await runEverything(api);
    expect((await (await Session.create(api)).send(echo('hi'))).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('preserves a value that exceeds the Vault limit in the original file', async ({ expect }) => {
    const home = makeHome({}, { ...OLD, HUGE: 'x1'.repeat(40_000) });
    const { api } = await startInProcess(home);
    await until('the move', () => !('GITHUB_TOKEN' in inFile(home)));
    expect(Object.keys(inFile(home))).toEqual(['HUGE']);
    expect(inFile(home).HUGE).toHaveLength(80_000);
    expect(await list(api)).toHaveLength(2);
  });

  it('forgets a moved secret as soon as the user deletes it', async ({ expect }) => {
    const home = makeHome(everything, OLD);
    const { api } = await startInProcess(home);
    await until('the move', () => !('CUSTOM_THING' in inFile(home)));
    const [entry] = await list(api);
    await api.call('DELETE', `/v1/vault/entries/${entry?.id}`);
    const session = await Session.create(api);
    await session.send(echo('{{secret:CUSTOM_THING}}'));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'error', output: 'Not run: there is no secret named CUSTOM_THING' }]);
  });
});

describe.concurrent('testing a key', () => {
  const start = async (answer: (url: string, headers: Headers) => Response | Promise<Response>) => {
    const asked: { url: string; headers: Headers; redirect: string | undefined }[] = [];
    const vaultFetch: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      asked.push({ url: String(url), headers, redirect: init?.redirect });
      return answer(String(url), headers);
    };
    const daemon = await startDaemon(makeHome().path, { provider: new FakeProvider(), vaultFetch });
    onFileFinished(() => daemon.stop());
    const { ApiClient: Client } = await import('../src/client.js');
    return { api: new Client(daemon.url, daemon.token), asked };
  };
  const test = async (api: ApiClient, entry: object) => api.call<{ result: string; message: string }>('POST', `/v1/vault/entries/${(await add(api, entry)).id}/test`, {});

  const PROBES = [
    ['anthropic', 'api.anthropic.com', 'x-api-key', KEY],
    ['openai', 'api.openai.com', 'authorization', `Bearer ${KEY}`],
    ['xai', 'api.x.ai', 'authorization', `Bearer ${KEY}`],
    ['deepgram', 'api.deepgram.com', 'authorization', `Token ${KEY}`],
    ['elevenlabs', 'api.elevenlabs.io', 'xi-api-key', KEY],
    ['stripe', 'api.stripe.com', 'authorization', `Bearer ${KEY}`],
    ['fly', 'api.machines.dev', 'authorization', `Bearer ${KEY}`],
    ['hetzner', 'api.hetzner.cloud', 'authorization', `Bearer ${KEY}`],
    ['github', 'api.github.com', 'authorization', `Bearer ${KEY}`],
  ] as const;

  it.for(PROBES)('asks %s once, with the key only in a header', async ([provider, host, header, value], { expect }) => {
    const { api, asked } = await start(() => Response.json({}));
    expect(await test(api, { ...API_KEY, provider })).toMatchObject({ result: 'works' });
    expect(await until('the authorized use to be saved', async () => (await list(api))[0]?.lastUsed)).toMatchObject({ by: 'Provider key test' });
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]?.url ?? '').host).toBe(host);
    expect(asked[0]?.url).not.toContain(KEY);
    expect(asked[0]?.headers.get(header)).toBe(value);
    expect(asked[0]?.redirect).toBe('error');
  });

  it.for([
    ['a refused key', 'openai', () => Response.json({ error: `bad key ${KEY}` }, { status: 401 }), 'refused'],
    ['a key that xAI refuses with 400', 'xai', () => Response.json({ error: 'Incorrect API key provided.' }, { status: 400 }), 'refused'],
    ['a key with few permissions', 'openai', () => Response.json({ detail: { status: 'missing_permissions' } }, { status: 401 }), 'works'],
    ['a check that is not allowed', 'openai', () => new Response('', { status: 403 }), 'unknown'],
    ['a rate limit', 'openai', () => new Response('', { status: 429 }), 'unknown'],
    ['a provider that is down', 'openai', () => new Response('', { status: 500 }), 'unknown'],
    ['no network', 'openai', () => Promise.reject(new TypeError(`fetch failed for ${KEY}`)), 'unknown'],
  ] as const)('explains %s without the key', async ([, provider, answer, result], { expect }) => {
    const { api, asked } = await start(answer);
    const tested = await test(api, { ...API_KEY, provider });
    expect(asked.map(({ url }) => new URL(url).host)).toEqual([PROBES.find(([name]) => name === provider)![1]]);
    expect(tested.result).toBe(result);
    expect(tested.message).not.toContain(KEY);
  });

  it('has no test for a key of an unknown provider', async ({ expect }) => {
    const { api, asked } = await start(() => Response.json({}));
    await expect(test(api, { ...API_KEY, name: 'CUSTOM', provider: null })).rejects.toThrow('no test');
    expect(asked).toEqual([]);
  });
});

describe.concurrent('encrypted backup', () => {
  it('restores arbitrary Vault form fields on a fresh computer without exposing their values', async ({ expect }) => {
    const source = await startInProcess(makeHome());
    const session = await Session.create(source.api);
    const form = { name: 'PROJECT', title: 'Project access', fields: [{ name: 'tenant', label: 'Tenant', kind: 'text' }, { name: 'token', label: 'Token' }] };
    const save = async (values: { tenant: string; token: string }, replace: boolean) => {
      const { approvals } = await session.send(call('request_secret_form', { ...form, replace }));
      await source.api.call('POST', `/v1/sessions/${session.id}/vault-forms/${approvals[0]?.callId}`, { values });
      await session.settled();
    };
    const values = { tenant: 'example-tenant-73', token: KEY };
    await save({ tenant: 'earlier', token: PASSWORD }, false);
    await save(values, true);
    const bundle = await backup(source.api);
    expect(JSON.stringify(await openBackup(bundle, PASSPHRASE))).not.toContain(PASSWORD);
    const home = makeHome();
    const fresh = await startInProcess(home);
    expect(await restore(fresh.api, bundle)).toEqual({ added: 1, updated: 0, unchanged: 0 });
    expect(await restore(fresh.api, bundle)).toEqual({ added: 0, updated: 0, unchanged: 1 });
    await fresh.daemon.stop();

    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    expect(await list(api)).toMatchObject([{ title: 'PROJECT' }]);
    await expect(add(api, { ...API_KEY, name: 'PROJECT_TOKEN' })).rejects.toThrow('409');
    const bot = await Session.create(api);
    await bot.send(call('vault_list', {}));
    const placeholders = '{{secret:PROJECT_TENANT}} {{secret:PROJECT_TOKEN}}';
    for (const name of placeholders.split(' ')) expect((await bot.results())[0]?.output).toContain(name);
    await runEverything(api);
    await bot.send(call('write_file', { path: 'project.txt', content: placeholders }));
    await bot.approveAll();
    expect(home.read('project.txt')).toBeNull();
    expect((await bot.results()).at(-1)?.status).toBe('denied');
    writeFileSync(home.file('project.txt'), values.token);
    await bot.send(call('read_file', { path: 'project.txt' }));
    const visible = JSON.stringify([bundle, await list(api), await session.events(), await bot.events(), provider.requests]);
    for (const secret of [KEY, PASSWORD]) expect(visible).not.toContain(secret);
    expect(visible).toContain('[redacted:PROJECT_TOKEN]');
  });

  it('restores every entry on a new Skydocked, and restoring again changes nothing', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    for (const entry of ALL) await add(api, entry);
    const bundle = await backup(api);
    for (const secret of [...SECRETS, 'GitHub', 'ana@example.com']) expect(bundle).not.toContain(secret);
    const home = makeHome();
    const fresh = (await startInProcess(home)).api;
    expect(await restore(fresh, bundle)).toEqual({ added: 4, updated: 0, unchanged: 0 });
    expect(await list(fresh)).toEqual(await list(api));
    expect(await restore(fresh, bundle)).toEqual({ added: 0, updated: 0, unchanged: 4 });
    expect(await savedFields(fresh)).toEqual(await savedFields(api));
  });

  it('refuses a wrong passphrase, a changed file and a foreign file, and leaves the vault as it was', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await add(api, API_KEY);
    const bundle = await backup(api);
    await add(api, LOGIN);
    const file = () => readFileSync(join(home.path, 'vault.enc'), 'utf8');
    const before = file();
    const parsed = JSON.parse(bundle) as { kdf: { N: number }; sealed: { data: string } };
    const changed = JSON.stringify({ ...parsed, sealed: { ...parsed.sealed, data: `AAAA${parsed.sealed.data.slice(4)}` } });
    const costly = JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, N: 2 ** 24 } });
    await expect(restore(api, bundle, 'a wrong passphrase')).rejects.toThrow('This passphrase does not open the backup. Nothing was changed.');
    await expect(restore(api, changed)).rejects.toThrow('does not open the backup');
    for (const text of [costly, '{}', 'hello']) await expect(restore(api, text)).rejects.toThrow('not a Skydocked Vault backup');
    expect(file()).toBe(before);
    expect(await list(api)).toHaveLength(2);
  });

  it('updates the entry that has the name, when a key was renamed on the other computer', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { id } = await add(api, { category: 'api_key', name: 'KEY_A', value: `${KEY}-a` });
    const first = await backup(api);
    const other = (await startInProcess(makeHome())).api;
    await restore(other, first);
    await add(other, { category: 'api_key', name: 'KEY_B', value: `${KEY}-old` });
    await edit(api, id, { name: 'KEY_B' });
    expect(await restore(other, await backup(api))).toEqual({ added: 0, updated: 1, unchanged: 0 });
    expect((await list(other)).map(({ title }) => title)).toEqual(['KEY_A', 'KEY_B']);
  });

  it('keeps the newer version of an entry', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { id } = await add(api, LOGIN);
    const old = await backup(api);
    await edit(api, id, { title: 'Newer' });
    expect(await restore(api, old)).toEqual({ added: 0, updated: 0, unchanged: 1 });
    expect(await list(api)).toMatchObject([{ title: 'Newer' }]);
    const newer = await backup(api);
    const other = (await startInProcess(makeHome())).api;
    await restore(other, old);
    expect(await restore(other, newer)).toEqual({ added: 0, updated: 1, unchanged: 0 });
    expect(await list(other)).toMatchObject([{ title: 'Newer' }]);
  });
});

describe.concurrent('importing', () => {
  it('saves a .env file in one step, once', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const text = `STRIPE_SECRET_KEY=sk_test_dummy_1\nEMPTY=\nNODE_ENV=production\nSTRIPE_SECRET_KEY=sk_test_dummy_1\n`;
    expect((await preview(api, text)).rows.map(({ title, status, isSuggested }) => [title, status, isSuggested])).toEqual([
      ['STRIPE_SECRET_KEY', 'duplicate', false],
      ['EMPTY', 'skipped', false],
      ['NODE_ENV', 'new', false],
      ['STRIPE_SECRET_KEY', 'new', true],
    ]);
    expect(await list(api)).toEqual([]);
    expect(await importAll(api, text)).toEqual({ added: 1, updated: 0, unchanged: 0 });
    expect(await importAll(api, text)).toEqual({ added: 0, updated: 0, unchanged: 0 });
    expect(await list(api)).toMatchObject([{ title: 'STRIPE_SECRET_KEY', provider: 'stripe' }]);
  });

  it('replaces a changed password only when its row is chosen, and keeps the 2FA key the export lacks', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, LOGIN);
    const text = `name,url,username,password,note\ngithub.com,https://github.com/,ana,another-Pa55,\n`;
    expect((await preview(api, text)).rows).toMatchObject([{ status: 'changed', isSuggested: false }]);
    expect(await importAll(api, text)).toEqual({ added: 0, updated: 0, unchanged: 0 });
    expect(await api.call('POST', '/v1/vault/import', { text, rows: [0], replace: [0] })).toEqual({ added: 0, updated: 1, unchanged: 0 });
    expect(await list(api)).toMatchObject([{ title: 'GitHub', hasTotp: true }]);
  });

  it('does not replace an entry that was saved after the preview', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const text = `LATE_KEY=dummy-from-file-1\n`;
    expect((await preview(api, text)).rows).toMatchObject([{ status: 'new' }]);
    await add(api, { category: 'api_key', name: 'LATE_KEY', value: 'dummy-typed-later-2' });
    expect(await api.call('POST', '/v1/vault/import', { text, rows: [0], replace: [] })).toEqual({ added: 0, updated: 0, unchanged: 1 });
    expect(await savedFields(api)).toMatchObject([{ name: 'LATE_KEY', value: 'dummy-typed-later-2' }]);
  });

  it('imports 1,000 logins in one write', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const rows = Array.from({ length: 1_000 }, (_, index) => `Site ${index},https://site${index}.example/,user${index},Dummy-pass-${index}!x`);
    const vault = join(home.path, 'vault.enc');
    const rename = fs.renameSync;
    let writes = 0;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to);
      if (to === vault) writes++;
    });
    try {
      expect(await importAll(api, ['name,url,username,password', ...rows].join('\n'))).toEqual({ added: 1_000, updated: 0, unchanged: 0 });
      expect(writes).toBe(1);
    } finally {
      spy.mockRestore();
    }
    const session = await Session.create(api);
    expect((await session.send('hello Dummy-pass-77!x')).lastTurn).toMatchObject({ status: 'completed' });
    expect(JSON.stringify(await session.events())).not.toContain('Dummy-pass-77!x');
  });
});
