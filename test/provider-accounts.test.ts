import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { LoginView } from '../src/cli-login.js';
import type { Selection } from '../src/selection.js';
import { makeHome, Session, spawnDaemon, until, type Home } from './helpers.js';
import { claude, delta, failing, sse, startServer, type Responder } from './model-server.js';
import { installNodeStub, installStubs, type Program, type Script } from './stubs.js';

type Account = { provider: string; id: string; label: string; isDefault: boolean; isNew: boolean; login: LoginView | null };
type Overview = { accounts: Account[]; connected: string[]; setAside: string[]; api: { provider: string; models: { id: string }[] }[]; cli: { provider: string; signedIn: boolean | null }[] };

const KEY = 'dummy-first-key-0123456789';
const OTHER = 'dummy-second-key-9876543210';
const SIGNED_OUT: Script = { signedIn: false };
const EVERY_CLI_SIGNED_OUT = { claude: SIGNED_OUT, codex: SIGNED_OUT, grok: SIGNED_OUT, opencode: { signedIn: false, version: '1.0.0' } };
const NO_KEYS = {
  ...Object.fromEntries(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_PROFILE', 'OPENAI_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'].map((name) => [name, ''])),
  ANTHROPIC_CONFIG_DIR: '/nonexistent',
};
const says = (text: string) => sse(delta({ content: text }, 'stop'));
const keyOf = ({ received }: Awaited<ReturnType<typeof startServer>>) => received.at(-1)?.headers.authorization?.replace('Bearer ', '');

/** Ollama gets an address where nothing listens, so that no test finds the one of this computer. */
async function start(home: Home, { cli = {}, env = {} }: { cli?: Partial<Record<Program, Script>>; env?: Record<string, string> } = {}) {
  const stubs = installStubs(home, { ...EVERY_CLI_SIGNED_OUT, ...cli });
  const daemon = await spawnDaemon(home, { env: { ...NO_KEYS, PATH: stubs.path, ...env } });
  return { ...daemon, stubs };
}
const NO_OLLAMA = { kind: 'ollama', baseURL: 'http://127.0.0.1:9/v1' };
const openai = async (...answers: Responder[]) => {
  const server = await startServer(...answers);
  return { server, provider: { kind: 'openai', model: 'm', baseURL: server.url }, providers: [NO_OLLAMA] };
};
const overview = (api: ApiClient) => api.call<Overview>('GET', '/v1/providers');
const accountsOf = async (api: ApiClient, provider: string) =>
  (await overview(api)).accounts.filter((each) => each.provider === provider).map(({ label, isDefault, isNew }) => `${label}${isDefault ? '*' : ''}${isNew ? '?' : ''}`);
const change = (api: ApiClient, provider: string, action: object) => api.call<{ id: string; login: LoginView | null; models?: { id: string }[] }>('POST', `/v1/providers/${provider}/accounts`, action);

async function endOf(api: ApiClient, selection?: Selection) {
  const session = await Session.create(api);
  await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hello', selection });
  await session.settled();
  const end = (await session.events()).findLast(({ kind }) => kind === 'turn_ended');
  if (end?.kind !== 'turn_ended') throw new Error('the turn did not end');
  return end;
}

/** What an older agentd wrote as soon as somebody added an account. */
function saveOldAccounts(home: Home, provider: string, more: object, keys: object = {}) {
  const accounts = [
    { provider, id: 'primary', label: 'Main', isDefault: true },
    { provider, id: '0b7c1f0e-7f5c-4f43-9d0e-6b1a4f0f6a01', label: 'Work', isDefault: false, ...more },
  ];
  writeFileSync(join(home.path, 'secrets.json'), JSON.stringify({ ...keys, 'provider-accounts': accounts }), { mode: 0o600 });
}

async function signIn(api: ApiClient, label: string) {
  const { id } = await change(api, 'claude-cli', { action: 'add', label, method: 'browser' });
  const status = async () => (await change(api, 'claude-cli', { action: 'status', id })).login;
  await until('the sign-in link', async () => (await status())?.url != null);
  return { id, finish: async (code = 'good-code#stub') => {
    await change(api, 'claude-cli', { action: 'submit', id, code });
    await until('the sign-in to end', async () => (await status())?.state !== 'pending');
  } };
}

describe.concurrent('an account exists only with a sign-in or a key', () => {
  it('reports none on a computer where nobody signed in', async ({ expect }) => {
    const { api } = await start(makeHome({ providers: [NO_OLLAMA] }));
    const { accounts, connected, setAside } = await overview(api);
    expect({ accounts, connected, setAside }).toEqual({ accounts: [], connected: ['fake'], setAside: [] });
  });

  it('names what the computer already has by where it comes from', async ({ expect }) => {
    const { api } = await start(makeHome({ providers: [NO_OLLAMA] }, { OPENAI_API_KEY: KEY }), { cli: { claude: {} }, env: { XAI_API_KEY: KEY } });
    const { accounts, connected } = await overview(api);
    expect(accounts.map(({ provider, id, label, isDefault }) => [provider, id, label, isDefault])).toEqual(expect.arrayContaining([
      ['openai', 'primary', 'Saved key', true], ['xai', 'primary', 'XAI_API_KEY', true], ['claude-cli', 'primary', 'This computer', true],
    ]));
    expect(accounts).toHaveLength(3);
    expect(connected.sort()).toEqual(['claude-cli', 'fake', 'openai', 'xai']);
  });

  it('keeps a program that does not say whether it is signed in', async ({ expect }) => {
    const home = makeHome({ providers: [NO_OLLAMA] });
    const { api, stubs } = await start(home);
    installNodeStub(stubs.directory, 'claude', "console.log('surprise'); process.exit();");
    // Windows cannot start this .exe, which agentd finds before the stub.
    writeFileSync(join(stubs.directory, process.platform === 'win32' ? 'codex.exe' : 'codex'), '#!/bin/sh\nexec /nonexistent/codex\n', { mode: 0o755 });
    expect(await accountsOf(api, 'claude-cli')).toEqual(['This computer*']);
    expect(await accountsOf(api, 'codex-cli')).toEqual(['This computer*']);
  });

  it('connects providers that need no account only while they list a model', async ({ expect }) => {
    const server = await startServer();
    server.served.models = failing(200, { models: [{ name: 'qwen2.5:0.5b' }] });
    const { api } = await start(makeHome({ providers: [{ kind: 'ollama', baseURL: server.url }] }), { cli: { opencode: { signedIn: false } } });
    const { accounts, connected } = await overview(api);
    expect(accounts).toEqual([]);
    expect(connected.sort()).toEqual(['fake', 'ollama', 'opencode-cli']);
  });

  it('sees an Anthropic sign-in that is not a named key', async ({ expect }) => {
    const home = makeHome({ providers: [NO_OLLAMA] });
    const folder = join(home.path, 'anthropic');
    mkdirSync(join(folder, 'configs'), { recursive: true });
    mkdirSync(join(folder, 'credentials'), { mode: 0o700 });
    writeFileSync(join(folder, 'configs', 'default.json'), JSON.stringify({ version: '1.0', authentication: { type: 'user_oauth' } }), { mode: 0o600 });
    const { api } = await start(home, { env: { ANTHROPIC_CONFIG_DIR: folder } });
    expect(await accountsOf(api, 'anthropic')).toEqual([]);
    writeFileSync(join(folder, 'credentials', 'default.json'), JSON.stringify({ version: '1.0', type: 'oauth_token', access_token: KEY }), { mode: 0o600 });
    expect(await accountsOf(api, 'anthropic')).toEqual(['This computer*']);
    expect((await overview(api)).connected).toContain('anthropic');
  });
});

describe.concurrent('adding and removing accounts', () => {
  it('tests the proposed key without a cached result before saving an account', async ({ expect }) => {
    const { server, ...config } = await openai();
    const home = makeHome(config);
    const { api } = await start(home);
    server.served.models = failing(200, { data: [{ id: 'model-one' }] });
    await change(api, 'openai', { action: 'add', label: 'Work', value: KEY, verify: true });
    expect(await accountsOf(api, 'openai')).toEqual(['Work*']);
    server.served.models = failing(401, { error: { message: OTHER } });
    await expect(change(api, 'openai', { action: 'add', label: 'Personal', value: OTHER, verify: true })).rejects.toThrow(/check the key/i);
    expect(server.lists.at(-1)?.headers.authorization).toBe(`Bearer ${OTHER}`);
    expect(await accountsOf(api, 'openai')).toEqual(['Work*']);
    expect(readFileSync(join(home.path, 'secrets.json'), 'utf8')).not.toContain(OTHER);
  });

  it('pins custom endpoints and credentials to separate accounts across a restart, including keyless LM Studio', async ({ expect }) => {
    const remote = await startServer(says('paid'));
    const local = await startServer(says('local'));
    remote.served.models = failing(200, { data: [{ id: 'paid' }] });
    local.served.models = failing(200, { data: [{ id: 'local' }] });
    const home = makeHome({ providers: [NO_OLLAMA] });
    const first = await start(home);
    const provider = 'openai-compatible';
    const paid = await change(first.api, provider, { action: 'add', label: 'Work', value: KEY, endpoint: remote.url });
    const free = await change(first.api, provider, { action: 'add', label: 'LM Studio', endpoint: local.url });
    expect(await accountsOf(first.api, provider)).toEqual(['Work*', 'LM Studio']);
    await change(first.api, provider, { action: 'default', id: free.id });
    await first.kill('SIGTERM');
    const { api } = await start(home);
    expect(await accountsOf(api, provider)).toEqual(['Work', 'LM Studio*']);
    expect((await overview(api)).api.find((entry) => entry.provider === provider)?.models).toMatchObject([{ id: 'local' }]);
    expect((await endOf(api, { provider, account: paid.id, model: 'paid' })).status).toBe('completed');
    expect((await endOf(api, { provider, model: 'local' })).status).toBe('completed');
    expect(keyOf(remote)).toBe(KEY);
    const localRequests = local.lists.length;
    expect((await change(api, provider, { action: 'check', id: paid.id })).models).toMatchObject([{ id: 'paid' }]);
    expect(local.lists).toHaveLength(localRequests);
    expect((await overview(api)).api.find((entry) => entry.provider === provider)?.models).toMatchObject([{ id: 'local' }]);
    expect(remote.lists.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`);
    remote.served.models = failing(401, { error: { message: 'rejected' } });
    await expect(change(api, provider, { action: 'check', id: paid.id })).rejects.toThrow(/check the key/i);
    expect(await accountsOf(api, provider)).toEqual(['Work', 'LM Studio*']);
    remote.served.models = failing(200, { data: [{ id: 'paid' }] });
    expect(keyOf(local)).toBeUndefined();
    expect(local.lists.every(({ headers }) => !headers.authorization)).toBe(true);
    await change(api, provider, { action: 'remove', id: free.id });
    expect((await overview(api)).api.find((entry) => entry.provider === provider)?.models).toMatchObject([{ id: 'paid' }]);
    expect((await endOf(api, { provider, account: free.id, model: 'local' })).status).toBe('failed');
    expect(remote.received.length).toBe(1);
  });

  it('never forwards a configured compatible server key to a new keyless endpoint', async ({ expect }) => {
    const original = await startServer(says('configured'));
    const local = await startServer(says('offline'));
    original.served.models = local.served.models = failing(200, { data: [{ id: 'shared-model' }] });
    const provider = 'openai-compatible';
    const home = makeHome({
      provider: { kind: provider, baseURL: original.url, model: 'shared-model', apiKeyName: 'CUSTOM_KEY' }, providers: [NO_OLLAMA],
    }, { CUSTOM_KEY: KEY });
    const { api } = await start(home);
    const { id } = await change(api, provider, { action: 'add', label: 'Local', endpoint: local.url });
    await change(api, provider, { action: 'default', id });
    await change(api, provider, { action: 'check', id });
    expect((await endOf(api)).status).toBe('completed');
    expect(local.lists.length).toBeGreaterThan(1);
    expect(local.lists.every(({ headers }) => !headers.authorization)).toBe(true);
    expect(local.received).toHaveLength(1);
    expect(keyOf(local)).toBeUndefined();
    await change(api, provider, { action: 'remove', id });
    expect((await endOf(api)).status).toBe('completed');
    expect(keyOf(original)).toBe(KEY);
  });

  it('rejects non-local HTTP, URL secrets and endpoint overrides on hosted providers', async ({ expect }) => {
    const { api } = await start(makeHome({ providers: [NO_OLLAMA] }));
    for (const endpoint of ['http://test.example/v1', 'https://test.example/v1?key=abc', 'https://username:secret@test.example/v1']) {
      await expect(change(api, 'openai-compatible', { action: 'add', value: KEY, endpoint })).rejects.toThrow();
    }
    const server = await startServer();
    await expect(change(api, 'openai', { action: 'add', value: KEY, endpoint: server.url })).rejects.toThrow();
    expect(server.lists).toEqual([]);
    expect((await overview(api)).accounts).toEqual([]);
  });

  it('uses the first key at once, moves the default when it goes, and ends with none', async ({ expect }) => {
    const { server, ...config } = await openai(says('one'), says('two'));
    const home = makeHome(config);
    const first = await start(home);
    const work = await change(first.api, 'openai', { action: 'add', label: 'Work', value: KEY });
    expect(await accountsOf(first.api, 'openai')).toEqual(['Work*']);
    expect(await endOf(first.api)).toMatchObject({ status: 'completed' });
    expect(keyOf(server)).toBe(KEY);
    await change(first.api, 'openai', { action: 'add', label: 'Home', value: OTHER });
    expect(await accountsOf(first.api, 'openai')).toEqual(['Work*', 'Home']);
    await change(first.api, 'openai', { action: 'remove', id: work.id });
    await first.kill('SIGTERM');

    const { api, kill } = await start(home);
    expect(await accountsOf(api, 'openai')).toEqual(['Home*']);
    expect(await endOf(api)).toMatchObject({ status: 'completed' });
    expect(keyOf(server)).toBe(OTHER);
    await change(api, 'openai', { action: 'remove', id: (await overview(api)).accounts[0]!.id });
    expect((await overview(api)).accounts).toEqual([]);
    expect((await overview(api)).connected).toEqual([]);
    await kill('SIGTERM');
    expect(await accountsOf((await start(home)).api, 'openai')).toEqual([]);
  });

  it('deletes a saved key, and only sets the environment aside until the user takes it back', async ({ expect }) => {
    const { server, ...config } = await openai(says('back'));
    const home = makeHome(config, { OPENAI_API_KEY: OTHER });
    const daemon = await start(home, { env: { XAI_API_KEY: KEY } });
    await change(daemon.api, 'openai', { action: 'remove', id: 'primary' });
    // `setAside` would mean that the key is still saved.
    expect(await overview(daemon.api)).toMatchObject({ accounts: [expect.objectContaining({ provider: 'xai' })], setAside: [], api: expect.arrayContaining([expect.objectContaining({ provider: 'openai', key: expect.objectContaining({ configured: false }) })]) });
    await daemon.kill('SIGTERM');

    const env = { OPENAI_API_KEY: KEY };
    const second = await start(home, { env });
    expect(await accountsOf(second.api, 'openai')).toEqual(['OPENAI_API_KEY*']);
    await change(second.api, 'openai', { action: 'remove', id: 'primary' });
    await second.kill('SIGTERM');

    const { api } = await start(home, { env });
    expect(await overview(api)).toMatchObject({ accounts: [], connected: [], setAside: ['openai'] });
    expect(await endOf(api)).toMatchObject({ status: 'failed', access: { trouble: 'no_account', provider: 'openai' } });
    expect(server.received).toEqual([]);
    await change(api, 'openai', { action: 'restore' });
    expect(await overview(api)).toMatchObject({ connected: ['openai'], setAside: [] });
    expect(await endOf(api)).toMatchObject({ status: 'completed' });
    expect(keyOf(server)).toBe(KEY);
  });

  it('sets a CLI sign-in aside without signing it out', async ({ expect }) => {
    const { api, stubs } = await start(makeHome({ provider: { kind: 'claude-cli' }, providers: [NO_OLLAMA] }), { cli: { claude: { replies: [{ answer: { text: 'hi', tool_calls: [] } }] } } });
    await change(api, 'claude-cli', { action: 'remove', id: 'primary' });
    const { cli, ...view } = await overview(api);
    expect(view).toMatchObject({ accounts: [], connected: [], setAside: ['claude-cli'] });
    expect(cli.find(({ provider }) => provider === 'claude-cli')?.signedIn).toBe(false);
    expect(await endOf(api)).toMatchObject({ status: 'failed', access: { trouble: 'no_account', provider: 'claude-cli' } });
    expect(stubs.recorded('claude')).toEqual([]);
    await change(api, 'claude-cli', { action: 'restore' });
    expect(await endOf(api)).toMatchObject({ status: 'completed' });
  });

  it('keeps answering while the default account is removed', async ({ expect }) => {
    const { api } = await start(makeHome({ provider: { kind: 'claude-cli' }, providers: [NO_OLLAMA] }));
    for (const label of ['Work', 'Home']) await (await signIn(api, label)).finish();
    const { accounts } = await overview(api);
    const removal = change(api, 'claude-cli', { action: 'remove', id: accounts[0]!.id });
    await Promise.all([removal, ...Array.from({ length: 8 }, () => overview(api))]);
    expect(await accountsOf(api, 'claude-cli')).toEqual(['Home*']);
  });

  it('counts a CLI account once its first sign-in is done, and forgets a cancelled one', async ({ expect }) => {
    const home = makeHome({ provider: { kind: 'claude-cli' }, providers: [NO_OLLAMA] });
    const { api, kill } = await start(home);
    const cancelled = await signIn(api, 'Oops');
    expect(await accountsOf(api, 'claude-cli')).toEqual(['Oops?']);
    expect((await overview(api)).connected).toEqual([]);
    await expect(change(api, 'claude-cli', { action: 'default', id: cancelled.id })).rejects.toThrow('Sign in to this account');
    expect((await change(api, 'claude-cli', { action: 'cancel', id: cancelled.id })).login?.state).toBe('cancelled');
    expect(await accountsOf(api, 'claude-cli')).toEqual([]);

    const failed = await signIn(api, 'Wrong');
    await failed.finish('bad-code');
    const work = await signIn(api, 'Work');
    await work.finish();
    expect(await accountsOf(api, 'claude-cli')).toEqual(['Wrong?', 'Work*']);
    await kill('SIGTERM');
    expect(await accountsOf((await start(home)).api, 'claude-cli')).toEqual(['Work*']);
  });
});

describe.concurrent('accounts that an older agentd saved', () => {
  it('drops an empty Main and uses the account that works, before anybody opens Settings', async ({ expect }) => {
    const { server, ...config } = await openai(says('hi'));
    const home = makeHome(config);
    saveOldAccounts(home, 'openai', { value: KEY });
    const { api } = await start(home);
    await until('the default to move', () => readFileSync(join(home.path, 'secrets.json'), 'utf8').includes('"label": "Work",\n      "isDefault": true'));
    expect(await endOf(api)).toMatchObject({ status: 'completed' });
    expect(keyOf(server)).toBe(KEY);
    expect(await accountsOf(api, 'openai')).toEqual(['Work*']);
  });

  it('keeps a Main that works, and asks a Bot pinned to an empty one to sign in', async ({ expect }) => {
    const { server, ...config } = await openai(says('hi'));
    const home = makeHome(config);
    saveOldAccounts(home, 'openai', { value: OTHER }, { OPENAI_API_KEY: KEY });
    const { api } = await start(home);
    expect(await accountsOf(api, 'openai')).toEqual(['Saved key*', 'Work']);
    const pinned = { provider: 'openai', model: 'm', account: 'primary' };
    expect(await endOf(api, pinned)).toMatchObject({ status: 'completed' });
    expect(keyOf(server)).toBe(KEY);

    const withoutKey = makeHome(config);
    saveOldAccounts(withoutKey, 'openai', { value: OTHER });
    const updated = await start(withoutKey);
    expect(await endOf(updated.api, pinned)).toMatchObject({ status: 'failed', access: { trouble: 'no_account', provider: 'openai' } });
    expect(server.received).toHaveLength(1);
  });

  it('moves the default of a CLI that is signed out, but not of one that does not say', async ({ expect }) => {
    const moved = makeHome({ provider: { kind: 'codex-cli' }, providers: [NO_OLLAMA] });
    saveOldAccounts(moved, 'codex-cli', {});
    expect(await accountsOf((await start(moved)).api, 'codex-cli')).toEqual(['Work*']);
    const kept = makeHome({ provider: { kind: 'codex-cli' }, providers: [NO_OLLAMA] });
    saveOldAccounts(kept, 'codex-cli', {});
    expect(await accountsOf((await start(kept, { cli: { codex: {} } })).api, 'codex-cli')).toEqual(['This computer*', 'Work']);
  });
});

describe.concurrent('a turn that fails says whether the user has to sign in', () => {
  /** Each text is what the real program or API answered to an invalid credential in December 2026. */
  const REFUSED = [
    ['claude-cli', 'claude', 'Failed to authenticate: OAuth session expired and could not be refreshed'],
    ['codex-cli', 'codex', 'Your access token could not be refreshed. Please log out and sign in again.'],
    ['codex-cli', 'codex', 'unexpected status 401 Unauthorized: Incorrect API key provided: sk-fake'],
    ['grok-cli', 'grok', 'Not signed in. To authenticate without a browser, run:\n  grok login --device-code'],
  ] as const;
  it.for(REFUSED)('%s refuses a sign-in that its status command still shows: %s %s', async ([kind, program, error], { expect }) => {
    const { api } = await start(makeHome({ provider: { kind }, providers: [NO_OLLAMA] }), { cli: { [program]: { replies: [{ error }] } } });
    expect(await endOf(api)).toMatchObject({ status: 'failed', access: { trouble: 'sign_in', provider: kind, account: { id: 'primary', label: 'This computer' } } });
    expect(await accountsOf(api, kind)).toEqual(['This computer*']);
    expect((await overview(api)).connected).toContain(kind);
  });

  it('still knows a sign-in that Claude Code emptied after it expired', async ({ expect }) => {
    const home = makeHome({ provider: { kind: 'claude-cli' }, providers: [NO_OLLAMA] });
    const { api, stubs, kill } = await start(home, { cli: { claude: { replies: [{ error: REFUSED[0][2] }] } } });
    await endOf(api);
    stubs.set('claude', { signedIn: false, replies: [{ error: 'Not logged in · Please run /login' }] });
    expect(await accountsOf(api, 'claude-cli')).toEqual(['This computer*']);
    await kill('SIGTERM');
    const { api: restarted } = await start(home, { cli: { claude: { signedIn: false, replies: [{ error: 'Not logged in · Please run /login' }] } } });
    expect(await endOf(restarted)).toMatchObject({ access: { trouble: 'sign_in', account: { id: 'primary', label: 'This computer' } } });
    expect((await overview(restarted)).connected).toEqual(['claude-cli']);
    await change(restarted, 'claude-cli', { action: 'remove', id: 'primary' });
    expect(await overview(restarted)).toMatchObject({ accounts: [], connected: [], setAside: [] });
  });

  it.for([
    ['openai', 401, { error: { message: 'Incorrect API key provided: x', code: 'invalid_api_key' } }],
    ['openrouter', 401, { error: { message: 'Invalid API key', code: 401 } }],
    ['xai', 400, { code: 'invalid-argument', error: 'Incorrect API key provided.' }],
    ['gemini', 400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }],
    ['anthropic', 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }],
  ] as const)('%s refuses the key of a named account', async ([kind, status, body], { expect }) => {
    const server = await startServer(failing(status, body), kind === 'anthropic' ? claude('hi') : says('hi'));
    const provider = { kind, model: 'm', baseURL: kind === 'anthropic' ? server.url.replace('/v1', '') : server.url };
    const home = makeHome({ provider, providers: [NO_OLLAMA] });
    const { api, log } = await start(home);
    const { id } = await change(api, kind, { action: 'add', label: 'Work', value: KEY });
    const end = await endOf(api);
    expect(end).toMatchObject({ status: 'failed', access: { trouble: 'api_key', provider: kind, account: { id, label: 'Work' } } });
    await change(api, kind, { action: 'replace', id, value: OTHER });
    for (const key of [KEY, OTHER]) expect(JSON.stringify([end, await overview(api), log])).not.toContain(key);
  });

  it('asks for an account where there is none', async ({ expect }) => {
    const { server, ...config } = await openai();
    const { api } = await start(makeHome(config));
    expect((await endOf(api)).access).toEqual({ trouble: 'no_account', provider: 'openai' });
    expect((await endOf(api, { provider: 'claude-cli' })).access).toEqual({ trouble: 'no_account', provider: 'claude-cli' });
    expect(server.received).toEqual([]);
  });

  it.for([
    ['a rate limit', failing(429, { error: { message: 'slow down' } })],
    ['missing credits', failing(402, { error: { message: 'pay first' } })],
    ['a forbidden model', failing(403, { error: { message: 'no access to this model' } })],
    ['a broken server', failing(500, { error: { message: 'oops' } })],
    ['a lost connection', (response) => response.destroy()],
  ] as [string, Responder][])('does not ask to sign in after %s', async ([, answer], { expect }) => {
    const { server: _, ...config } = await openai(answer);
    const { api } = await start(makeHome(config, { OPENAI_API_KEY: KEY }));
    const end = await endOf(api);
    expect(end.status).toBe('failed');
    expect(end.access).toBeUndefined();
  });

  it('does not ask to sign in when a CLI cannot reach its provider', async ({ expect }) => {
    const { api } = await start(makeHome({ provider: { kind: 'claude-cli' }, providers: [NO_OLLAMA] }), { cli: { claude: { replies: [{ error: 'API Error: Connection refused (ECONNREFUSED)' }] } } });
    expect((await endOf(api)).access).toBeUndefined();
  });
});
