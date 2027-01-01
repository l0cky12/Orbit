import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { FakeProvider } from '../src/fake.js';
import { EncryptedFileKeychain } from '../src/keychain.js';
import { expectPrivateFile, makeHome, Session, startInProcess, type Home } from './helpers.js';
import { delta, sse, startServer } from './model-server.js';

const FIRST = 'dummy-first-key-0123456789';
const SECOND = 'dummy-second-key-9876543210';
const ID = '6f7b2f0e-5c1a-4b7e-9d55-0a1b2c3d4e5f';
const ACCOUNT = { provider: 'openai', id: ID, label: 'Work', isDefault: false };

type Key = { name: string; configured: boolean; source: string | null };
const file = (home: Home) => join(home.path, 'provider-keys.enc');
const text = (home: Home) => readFileSync(join(home.path, 'secrets.json'), 'utf8');
const inSecretsFile = (home: Home) => JSON.parse(text(home)) as Record<string, unknown>;
const writeSecrets = (home: Home, content: unknown) => writeFileSync(join(home.path, 'secrets.json'), JSON.stringify(content), { mode: 0o600 });
const keyOf = async (api: ApiClient, kind: string) => (await api.call<{ api: { provider: string; key: Key | null }[] }>('GET', '/v1/providers')).api.find(({ provider }) => provider === kind)?.key;
const save = (api: ApiClient, value: string) => api.call('PUT', '/v1/providers/openai/key', { value });
const noKeychain = () => vi.spyOn(EncryptedFileKeychain.prototype, 'get').mockRejectedValue(new Error('it is locked'));

/** The environment of the person who runs the tests wins over a saved key. */
for (const name of ['OPENAI_API_KEY', 'DEEPGRAM_API_KEY']) vi.stubEnv(name, '');
afterEach(() => void vi.restoreAllMocks());

describe('API keys that an older version saved as text', () => {
  it('encrypts them at the start, and leaves everything else in secrets.json', async () => {
    const home = makeHome();
    writeSecrets(home, { OPENAI_API_KEY: ` ${FIRST}\n`, GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id', 'provider-accounts': [{ ...ACCOUNT, value: `${SECOND}\n` }] });
    const { api, daemon } = await startInProcess(home);
    expect(await keyOf(api, 'openai')).toMatchObject({ configured: true, source: 'provider-keys.enc' });
    expect(inSecretsFile(home)).toEqual({ GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id', 'provider-accounts': [ACCOUNT] });
    for (const key of [FIRST, SECOND]) expect(readFileSync(file(home), 'latin1')).not.toContain(key);
    expectPrivateFile(file(home));
    await daemon.stop();

    const restarted = await startInProcess(home);
    await restarted.api.call('POST', '/v1/providers/openai/accounts', { action: 'default', id: ID });
    expect(await keyOf(restarted.api, 'openai')).toMatchObject({ configured: true, source: 'provider-keys.enc' });
    const session = await Session.create(restarted.api);
    await session.send(`my keys are ${FIRST} and ${SECOND}`);
    const events = JSON.stringify(await session.events());
    for (const key of [FIRST, SECOND]) expect(events).not.toContain(key);
  });

  it('takes a key that a person adds to secrets.json later instead of the saved one', async () => {
    const home = makeHome();
    const first = await startInProcess(home);
    await save(first.api, FIRST);
    await first.daemon.stop();
    writeSecrets(home, { OPENAI_API_KEY: SECOND });
    const second = await startInProcess(home);
    expect(inSecretsFile(home)).toEqual({});
    await second.daemon.stop();
    const session = await Session.create((await startInProcess(home)).api);
    await session.send(`now ${SECOND}`);
    expect(JSON.stringify(await session.events())).not.toContain(SECOND);
  });

  it('keeps them usable in secrets.json while the keychain does not open, also when an account changes', async () => {
    const home = makeHome();
    writeSecrets(home, { OPENAI_API_KEY: FIRST, 'provider-accounts': [{ ...ACCOUNT, value: SECOND }] });
    const locked = noKeychain();
    const { api } = await startInProcess(home);
    expect(await keyOf(api, 'openai')).toMatchObject({ configured: true, source: 'secrets.json' });
    expect((await (await Session.create(api)).send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    await api.call('POST', '/v1/providers/openai/accounts', { action: 'rename', id: ID, label: 'Office' });
    expect(inSecretsFile(home)).toMatchObject({ OPENAI_API_KEY: FIRST, 'provider-accounts': expect.arrayContaining([{ ...ACCOUNT, label: 'Office', value: SECOND }]) });
    await expect(save(api, SECOND)).rejects.toThrow('503: The saved API keys are locked');
    expect(existsSync(file(home))).toBe(false);

    locked.mockRestore();
    await save(api, SECOND);
    expect(text(home)).not.toMatch(/dummy-/);
    expect(await keyOf(api, 'openai')).toMatchObject({ configured: true, source: 'provider-keys.enc' });
  });
});

describe('adding a key to an anonymous compatible server', () => {
  it.each(['missing key file', 'interrupted save'])('refuses anonymous requests and supports retry (%s)', async (failure) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')));
    const home = makeHome({ provider: { kind: 'openai-compatible', model: 'sample', baseURL: server.url } });
    const first = await startInProcess(home, null);
    const path = '/v1/providers/openai-compatible/accounts';
    const { id } = await first.api.call<{ id: string }>('POST', path, { action: 'add', label: 'Local', endpoint: server.url });
    await first.api.call('POST', path, { action: 'default', id });
    const send = async (api: ApiClient) => (await (await Session.create(api)).send('hello')).lastTurn;
    const replace = (api: ApiClient, value: string) => api.call('POST', path, { action: 'replace', id, value });
    expect(await send(first.api)).toMatchObject({ status: 'completed' });
    const before = server.received.length;
    expect(before).toBeGreaterThan(0);
    for (const request of server.received) expect(request.headers.authorization).toBeUndefined();
    if (failure === 'interrupted save') {
      const locked = noKeychain();
      await expect(replace(first.api, FIRST)).rejects.toThrow(/locked/);
      locked.mockRestore();
      expect(await send(first.api)).toMatchObject({ status: 'failed' });
      expect(server.received).toHaveLength(before);
    } else {
      await replace(first.api, FIRST);
      expect(await send(first.api)).toMatchObject({ status: 'completed' });
      expect(server.received.length).toBeGreaterThan(before);
      for (const request of server.received.slice(before)) expect(request.headers.authorization).toBe(`Bearer ${FIRST}`);
    }
    await first.daemon.stop();
    if (failure === 'missing key file') renameSync(file(home), file(home) + '.backup');
    const { api } = await startInProcess(home, null);
    const lists = server.lists.length;
    const turns = server.received.length;
    await expect(api.call('POST', path, { action: 'check', id })).rejects.toThrow(/needs an API key/);
    expect(await send(api)).toMatchObject({ status: 'failed' });
    expect(server.lists).toHaveLength(lists);
    expect(server.received).toHaveLength(turns);
    await replace(api, SECOND);
    expect(await send(api)).toMatchObject({ status: 'completed' });
    expect(server.received.length).toBeGreaterThan(turns);
    for (const request of server.received.slice(turns)) expect(request.headers.authorization).toBe(`Bearer ${SECOND}`);
  });
});

describe('a locked keyring', () => {
  it('starts and refuses turns, and goes on without a restart when the keyring opens', async () => {
    const home = makeHome();
    const first = await startInProcess(home);
    await save(first.api, FIRST);
    const fact = await first.api.call<{ id: number }>('POST', '/v1/memories', { text: 'Likes tea' });
    await first.daemon.stop();
    const locked = noKeychain();
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    await expect(Session.create(api)).rejects.toThrow('503: The saved API keys are locked');
    await expect(api.call('GET', '/v1/providers')).rejects.toThrow('503: The saved API keys are locked');
    await expect(api.call('GET', '/v1/speech-providers')).rejects.toThrow('503: The saved API keys are locked');
    const texts: [string, object][] = [
      ['/v1/memories', { text: FIRST }],
      ['/v1/dictionary', { words: [FIRST] }],
      ['/v1/cron', { expression: '0 9 * * *', prompt: FIRST }],
      ['/v1/voice/cleanup', { transcript: FIRST }],
    ];
    for (const [path, body] of texts) await expect(api.call('POST', path, body), path).rejects.toThrow('503: The saved API keys are locked');
    await expect(api.call('PATCH', `/v1/memories/${fact.id}`, { text: FIRST })).rejects.toThrow('503: The saved API keys are locked');
    expect(provider.requests).toEqual([]);
    locked.mockRestore();
    expect(await keyOf(api, 'openai')).toMatchObject({ configured: true });
    expect((await (await Session.create(api)).send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('never writes over keys that it cannot read', async () => {
    const home = makeHome();
    const first = await startInProcess(home);
    await save(first.api, FIRST);
    await first.daemon.stop();
    writeFileSync(file(home), '{"version":1}');
    const { api } = await startInProcess(home);
    await expect(save(api, SECOND)).rejects.toThrow('Move it away, then add the API keys again');
    expect(readFileSync(file(home), 'utf8')).toBe('{"version":1}');
  });

  it('is not asked for while no key is saved', async () => {
    const get = vi.spyOn(EncryptedFileKeychain.prototype, 'get');
    const { api } = await startInProcess(makeHome());
    await api.call('GET', '/v1/providers');
    await api.call('DELETE', '/v1/providers/openai/key');
    expect(get).not.toHaveBeenCalled();
  });
});
