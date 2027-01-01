import { ordinary } from './review-fixture.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { KeyStatus } from '../src/api-keys.js';
import type { ApiClient } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import { HOSTED, HOSTED_KINDS } from '../src/hosted-providers.js';
import type { SessionView } from '../src/engine.js';
import type { Selection } from '../src/selection.js';
import { allowOtherReaders, call, expectPrivateFile, makeHome, Session, spawnDaemon, type DaemonProcess, type Home } from './helpers.js';
import { installStubs } from './stubs.js';
import { callPart, candidate, claude, delta, sse, startServer, type Responder } from './model-server.js';

type ProviderView = Selection & { name?: string; brand?: string; key: KeyStatus | null; problem: string | null };

const FIRST = 'dummy-first-key-0123456789';
const SECOND = 'dummy-second-key-9876543210';
const NO_KEYS = {
  ...Object.fromEntries(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'OPENAI_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'].map((name) => [name, ''])),
  ANTHROPIC_CONFIG_DIR: '/nonexistent',
};

const says = (text: string) => sse(delta({ content: text }, 'stop'));
const PROVIDERS: { kind: string; keyName: string; config?: object; answer(text: string): Responder }[] = [
  { kind: 'anthropic', keyName: 'ANTHROPIC_API_KEY', answer: claude },
  { kind: 'openai', keyName: 'OPENAI_API_KEY', answer: says },
  { kind: 'xai', keyName: 'XAI_API_KEY', answer: says },
  { kind: 'openrouter', keyName: 'OPENROUTER_API_KEY', answer: says },
  { kind: 'ollama', keyName: 'OLLAMA_KEY', config: { apiKeyName: 'OLLAMA_KEY' }, answer: says },
  { kind: 'openai-compatible', keyName: 'CUSTOM_KEY', config: { apiKeyName: 'CUSTOM_KEY' }, answer: says },
  { kind: 'gemini', keyName: 'GEMINI_API_KEY', answer: (text) => sse(candidate([{ text }], 'STOP')) },
];
const VARIABLES = [
  { kind: 'openai', variable: 'OPENAI_API_KEY', text: FIRST, keyName: 'OPENAI_API_KEY', answer: says },
  { kind: 'anthropic', variable: 'ANTHROPIC_API_KEY', text: FIRST, keyName: 'ANTHROPIC_API_KEY', answer: claude },
  { kind: 'anthropic', variable: 'ANTHROPIC_AUTH_TOKEN', text: FIRST, keyName: 'ANTHROPIC_API_KEY', answer: claude },
  { kind: 'anthropic', variable: 'ANTHROPIC_CUSTOM_HEADERS', text: `X-Team: skydocked\nX-Api-Key: ${FIRST}`, keyName: 'ANTHROPIC_API_KEY', answer: claude },
];

type Server = Awaited<ReturnType<typeof startServer>>;
const noModels = startServer();
const addressOf = (kind: string, { url }: Server) => (kind === 'anthropic' ? url.replace('/v1', '') : url);
const keySent = ({ received }: Server) => {
  const { authorization, 'x-api-key': anthropic, 'x-goog-api-key': gemini } = received.at(-1)?.headers ?? {};
  return authorization?.replace('Bearer ', '') ?? anthropic ?? gemini;
};

/** Keeps each daemon off the internet and away from the programs of this computer. */
async function start(home: Home, env: Record<string, string> = {}): Promise<DaemonProcess> {
  const path = join(home.path, 'config.json');
  const { provider, providers = [], ...config } = JSON.parse(readFileSync(path, 'utf8')) as { provider: { kind: string }; providers?: { kind: string }[] };
  const known = [provider, ...providers].map(({ kind }) => kind);
  const server = await noModels;
  const others = PROVIDERS.flatMap(({ kind }) => (known.includes(kind) || kind === 'openai-compatible' ? [] : [{ kind, baseURL: addressOf(kind, server) }]));
  writeFileSync(path, JSON.stringify({ ...config, provider, providers: [...providers, ...others] }));
  return spawnDaemon(home, { env: { ...NO_KEYS, PATH: installStubs(home).path, ...env } });
}
const save = (api: ApiClient, kind: string, value: unknown) => api.call<ProviderView>('PUT', `/v1/providers/${kind}/key`, { value });
const remove = (api: ApiClient, kind: string) => api.call<ProviderView>('DELETE', `/v1/providers/${kind}/key`);
const list = async (api: ApiClient) => (await api.call<{ api: ProviderView[] }>('GET', '/v1/providers')).api;
/** The files of the daemon that hold the text of a key. */
const filesWith = (home: Home, key: string) =>
  readdirSync(home.path, { recursive: true, withFileTypes: true }).flatMap((entry) => (entry.isFile() && readFileSync(join(entry.parentPath, entry.name), 'latin1').includes(key) ? [entry.name] : []));
const saved = (home: Home) => JSON.parse(readFileSync(join(home.path, 'secrets.json'), 'utf8')) as Record<string, string>;

async function ask(api: ApiClient, session: Session, selection?: Selection): Promise<SessionView['lastTurn']> {
  await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hello', selection });
  return (await session.settled()).lastTurn;
}

async function outputs(home: Home, daemon: DaemonProcess, session: Session): Promise<string> {
  const views = [await session.view(), await session.events(), await daemon.api.call('GET', '/v1/providers')];
  await daemon.kill('SIGTERM');
  const database = readdirSync(home.path).filter((name) => name.startsWith('agentd.sqlite')).map((name) => readFileSync(join(home.path, name), 'latin1'));
  return [JSON.stringify(views), ...database, ...daemon.log].join('\n');
}

describe.concurrent('API keys', () => {
  it.for(PROVIDERS)('saves, updates and deletes the key of $kind while the daemon runs', async ({ kind, keyName, config, answer }, { expect }) => {
    const server = await startServer(answer(`I saw ${FIRST}`), answer(`I saw ${FIRST} and ${SECOND}`));
    const home = makeHome({ providers: [{ kind, baseURL: addressOf(kind, server), ...config }] }, { GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const daemon = await start(home);
    const session = await Session.create(daemon.api);
    const selection = { provider: kind, model: 'picked-model' };
    const noKey = { status: 'failed', reason: expect.stringContaining(`${kind} has no API key: set ${keyName} in the daemon environment or in secrets.json`) };
    expect(await ask(daemon.api, session, selection)).toMatchObject(noKey);

    const configured = { provider: kind, key: { name: keyName, configured: true, source: 'provider-keys.enc', shadowedBy: null }, problem: null };
    expect(await save(daemon.api, kind, ` ${FIRST}\n`)).toMatchObject(configured);
    expect(filesWith(home, FIRST)).toEqual([]);
    expectPrivateFile(join(home.path, 'provider-keys.enc'));
    expect(await ask(daemon.api, session, selection)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(FIRST);
    expect(await session.reply()).toBe(`I saw [redacted:${keyName}]`);

    expect(await save(daemon.api, kind, SECOND)).toMatchObject(configured);
    expectPrivateFile(join(home.path, 'provider-keys.enc'));
    expect(filesWith(home, SECOND)).toEqual([]);
    expect(await ask(daemon.api, session, selection)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
    expect(await session.reply()).toBe(`I saw [redacted:${keyName}] and [redacted:${keyName}]`);

    for (let index = 0; index < 2; index++) {
      expect(await remove(daemon.api, kind)).toMatchObject({ provider: kind, key: { name: keyName, configured: false, source: null, shadowedBy: null } });
    }
    expect(saved(home)).toEqual({ GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    expect(await ask(daemon.api, session, selection)).toMatchObject(noKey);
    expect(server.received).toHaveLength(2);

    const seen = await outputs(home, daemon, session);
    for (const key of [FIRST, SECOND]) expect(seen).not.toContain(key);
  });

  it.for(PROVIDERS.filter(({ kind }) => kind === 'openai' || kind === 'anthropic'))('changes the key of $kind as the default provider, and keeps it after a restart', async ({ kind, answer }, { expect }) => {
    const server = await startServer(answer('hi'));
    const home = makeHome({ provider: { kind, model: 'm', baseURL: addressOf(kind, server) } });
    const daemon = await start(home);
    const session = await Session.create(daemon.api);
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'failed' });
    for (const key of [FIRST, SECOND]) {
      await save(daemon.api, kind, key);
      expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
      expect(keySent(server)).toBe(key);
    }
    await daemon.kill('SIGTERM');
    const restarted = await start(home);
    expect(await ask(restarted.api, new Session(restarted.api, session.id))).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
  });

  it.for(VARIABLES)('uses the environment first and says that it shadows a saved key: $variable', async ({ kind, variable, text, keyName, answer }, { expect }) => {
    const server = await startServer(answer(`I saw ${FIRST}`));
    const home = makeHome({ provider: { kind, model: 'm', baseURL: addressOf(kind, server) } });
    const daemon = await start(home, { [variable]: text });
    const fromEnvironment = { name: keyName, configured: true, source: 'environment', shadowedBy: null };
    expect((await list(daemon.api)).find(({ provider }) => provider === kind)?.key).toEqual(fromEnvironment);
    expect((await save(daemon.api, kind, SECOND)).key).toEqual({ ...fromEnvironment, shadowedBy: variable });
    expect(saved(home)).not.toHaveProperty(keyName);
    const session = await Session.create(daemon.api);
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(FIRST);
    expect((await remove(daemon.api, kind)).key).toEqual(fromEnvironment);
    const seen = await outputs(home, daemon, session);
    for (const key of [FIRST, SECOND]) expect(seen).not.toContain(key);
  });

  it('never gives a provider key to a tool, also for a provider that is not the default', async ({ expect }) => {
    const daemon = await start(makeHome({}, { OPENAI_API_KEY: FIRST }));
    await save(daemon.api, 'xai', SECOND);
    const session = await Session.create(daemon.api);
    for (const name of ['OPENAI_API_KEY', 'XAI_API_KEY']) {
      expect(await session.send(call('write_file', { path: 'a', content: `{{secret:${name}}}` }))).toMatchObject({ approvals: [] });
      expect((await session.results()).at(-1)?.output).toBe(`Not run: there is no secret named ${name}`);
    }
  });

  it('refuses a bad key or provider with a 400 and changes nothing', async ({ expect }) => {
    const home = makeHome();
    const daemon = await start(home);
    for (const value of ['', '   ', 'short', 'two\nlines-of-key', `${FIRST}é`, 'x'.repeat(4_001), 12_345_678, null]) {
      await expect(save(daemon.api, 'openai', value)).rejects.toThrow('400');
    }
    await expect(save(daemon.api, 'openai', 'short')).rejects.toThrow('must have at least 8 characters');
    for (const provider of ['unknown', 'fake', 'claude-cli', 'DAEMON_TOKEN', 'OPENAI_API_KEY', '__proto__']) {
      await expect(save(daemon.api, provider, FIRST)).rejects.toThrow('400: there is no such API-key provider');
      await expect(remove(daemon.api, provider)).rejects.toThrow('400: there is no such API-key provider');
    }
    await expect(save(daemon.api, 'ollama', FIRST)).rejects.toThrow('400: ollama has no key name: set apiKeyName');
    await expect(daemon.api.call('PUT', '/v1/providers/openai/key', { value: FIRST, name: 'DAEMON_TOKEN' })).rejects.toThrow('400');
    const { url } = JSON.parse(readFileSync(join(home.path, 'endpoint.json'), 'utf8')) as { url: string };
    for (const method of ['PUT', 'DELETE']) expect((await fetch(`${url}/v1/providers/openai/key`, { method })).status).toBe(401);
    expect(saved(home)).toEqual({});
    await daemon.kill('SIGTERM');
    expect(daemon.log.join('\n')).not.toContain(FIRST);
  });

  it('refuses to change a secrets file that other users can read or that is damaged', async ({ expect }) => {
    const home = makeHome({}, { OPENAI_API_KEY: FIRST });
    const path = join(home.path, 'secrets.json');
    const daemon = await start(home);
    allowOtherReaders(path);
    await expect(save(daemon.api, 'openai', SECOND)).rejects.toThrow('500: cannot change the saved API keys: ');
    await expect(remove(daemon.api, 'openai')).rejects.toThrow(process.platform === 'win32' ? 'open to other users' : 'is readable by other users; run: chmod 600');
    if (process.platform === 'win32') execFileSync('icacls.exe', [path, '/remove:g', '*S-1-1-0']);
    else chmodSync(path, 0o600);
    writeFileSync(path, '{"OPENAI_API_KEY": "dummy-');
    await expect(save(daemon.api, 'openai', SECOND)).rejects.toThrow('it is not valid JSON');
    expect(readFileSync(path, 'utf8')).toBe('{"OPENAI_API_KEY": "dummy-');
    expect((await list(daemon.api)).find(({ provider }) => provider === 'openai')?.key).toMatchObject({ configured: true, source: 'provider-keys.enc' });
  });

  it('saves over what a crash left behind, and keeps names added to the file by hand', async ({ expect }) => {
    const home = makeHome();
    const path = join(home.path, 'secrets.json');
    const daemon = await start(home);
    writeFileSync(join(home.path, 'provider-keys.enc.new'), '{"OPENAI', { mode: 0o644 });
    writeFileSync(path, JSON.stringify({ ADDED_BY_HAND: 'dummy-added-secret' }));
    await save(daemon.api, 'openai', FIRST);
    expect(saved(home)).toEqual({ ADDED_BY_HAND: 'dummy-added-secret' });
  });
});

describe.concurrent('provider for each turn', () => {
  it('sends each turn to the server of its provider, with the key and model of that provider', async ({ expect }) => {
    const servers = await Promise.all(PROVIDERS.map(async (provider) => ({ ...provider, server: await startServer(provider.answer(`from ${provider.kind}`)) })));
    const configs = servers.map(({ kind, server, config }) => ({ kind, model: `model-of-${kind}`, baseURL: addressOf(kind, server), ...config }));
    const keyOf = (kind: string) => `dummy-key-of-${kind}`;
    const home = makeHome({ provider: configs[0], providers: configs.slice(1) }, Object.fromEntries(servers.map(({ kind, keyName }) => [keyName, keyOf(kind)])));
    const daemon = await start(home);
    const session = await Session.create(daemon.api);
    for (const { kind, server } of [...servers.slice(1), ...servers.slice(0, 1)]) {
      expect(await ask(daemon.api, session, { provider: kind })).toMatchObject({ status: 'completed' });
      expect(await session.reply()).toBe(`from ${kind}`);
      expect(keySent(server)).toBe(keyOf(kind));
      const request = server.received.at(-1);
      expect(kind === 'gemini' ? request?.url : request?.body.model).toContain(`model-of-${kind}`);
      expect(await ask(daemon.api, session, { provider: kind, model: 'picked-model' })).toMatchObject({ status: 'completed' });
      const picked = server.received.at(-1);
      expect(kind === 'gemini' ? picked?.url : picked?.body.model).toContain('picked-model');
    }
    expect(servers.map(({ server }) => server.received.length)).toEqual(servers.map(() => 2));
  });

  it('lists every API-key provider, and names the setting that a turn is missing', async ({ expect }) => {
    const daemon = await start(makeHome({}, { XAI_API_KEY: FIRST, GEMINI_API_KEY: 'two words-key' }));
    const missing = (name: string) => ({ name, configured: false, source: null, shadowedBy: null });
    const inFile = (name: string) => ({ name, configured: true, source: 'provider-keys.enc', shadowedBy: null });
    const noKey = (kind: string, name: string) => `${kind} has no API key: set ${name} in the daemon environment or in secrets.json`;
    const badKey = 'the API key of gemini in GEMINI_API_KEY must have only characters that an HTTP header can carry';
    const noServer = 'openai-compatible has no server: set baseURL for it in config.json and restart the daemon';
    const noList = { models: [], modelsProblem: null };
    const listed = await list(daemon.api);
    const newcomers = HOSTED_KINDS.filter((kind) => !['openai', 'xai', 'openrouter'].includes(kind));
    for (const kind of newcomers) {
      const { name, brand, provider, ...rest } = listed.find((each) => each.provider === kind)!;
      expect({ name, provider, rest }).toEqual({ name: HOSTED[kind].name, provider: kind, rest: { key: missing(HOSTED[kind].keyName), problem: noKey(kind, HOSTED[kind].keyName), ...noList } });
      expect(brand).toBeTruthy();
    }
    expect(listed.filter(({ provider }) => !newcomers.includes(provider as never)).map(({ name: _, brand: _brand, ...each }) => each)).toEqual([
      { provider: 'anthropic', model: 'claude-opus-5-6', effort: 'medium', key: missing('ANTHROPIC_API_KEY'), problem: null, ...noList },
      { provider: 'openai', key: missing('OPENAI_API_KEY'), problem: noKey('openai', 'OPENAI_API_KEY'), ...noList },
      { provider: 'xai', key: inFile('XAI_API_KEY'), problem: null, ...noList },
      { provider: 'openrouter', key: missing('OPENROUTER_API_KEY'), problem: noKey('openrouter', 'OPENROUTER_API_KEY'), ...noList },
      { provider: 'ollama', key: null, problem: null, ...noList },
      { provider: 'openai-compatible', key: null, problem: noServer, ...noList },
      { provider: 'gemini', key: inFile('GEMINI_API_KEY'), problem: badKey, ...noList },
    ]);
    const session = await Session.create(daemon.api);
    const failures = { openai: noKey('openai', 'OPENAI_API_KEY'), gemini: badKey, 'openai-compatible': noServer };
    for (const [provider, reason] of Object.entries(failures)) {
      expect(await ask(daemon.api, session, { provider, model: 'm' })).toMatchObject({ status: 'failed', reason: `model call failed: ${reason}` });
    }
    expect(await ask(daemon.api, session, { provider: 'xai' })).toMatchObject({ status: 'failed', reason: expect.stringContaining('xai has no model: choose one for this turn') });
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
  });

  it('names the key when Anthropic refuses it', async ({ expect }) => {
    const server = await startServer((response) => {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${FIRST}` } }));
    });
    const provider = { kind: 'anthropic', baseURL: server.url.replace('/v1', '') };
    const daemons = { ANTHROPIC_API_KEY: await start(makeHome({ provider }, { ANTHROPIC_API_KEY: FIRST })), ANTHROPIC_AUTH_TOKEN: await start(makeHome({ provider }), { ANTHROPIC_AUTH_TOKEN: FIRST }) };
    for (const [name, { api }] of Object.entries(daemons)) {
      expect(await ask(api, await Session.create(api))).toMatchObject({ status: 'failed', reason: expect.stringContaining(`anthropic rejected its API key: check ${name}`) });
    }
  });

  it('continues with Anthropic after another provider called a tool', async ({ expect }) => {
    const openrouter = await startServer(sse(callPart(0, 'call.1', 'list_files', '{"path":"."}'), callPart(1, 'call_2e1', 'list_files', '{"path":"."}'), delta({}, 'tool_calls')), says(JSON.stringify(ordinary)), says(JSON.stringify(ordinary)), says('listed'));
    const anthropic = await startServer(claude('hi'));
    const providers = [
      { kind: 'openrouter', model: 'm', baseURL: openrouter.url },
      { kind: 'anthropic', baseURL: anthropic.url.replace('/v1', '') },
    ];
    const daemon = await start(makeHome({ providers }, { OPENROUTER_API_KEY: FIRST, ANTHROPIC_API_KEY: SECOND }));
    const session = await Session.create(daemon.api);
    expect(await ask(daemon.api, session, { provider: 'openrouter' })).toMatchObject({ status: 'completed' });
    expect(await ask(daemon.api, session, { provider: 'anthropic' })).toMatchObject({ status: 'completed' });
    const ids = [...JSON.stringify(anthropic.received[0]?.body.messages).matchAll(/"(?:id|tool_use_id)":"([^"]*)"/g)].map(([, id]) => id);
    expect(ids).toEqual([expect.stringMatching(/^[\w-]+$/), 'call_2e1', ids[0], 'call_2e1']);
    expect(ids[0]).not.toBe('call_2e1');
  });

  it('refuses two entries for one provider', ({ expect }) => {
    const home = makeHome({ provider: { kind: 'openai', model: 'm' }, providers: [{ kind: 'openai' }] });
    expect(() => loadConfig(home.path)).toThrow('has more than one entry for the provider openai');
  });
});

describe.concurrent('named provider accounts', () => {
  it('replaces the active named key independently of the original key, including after restart', async ({ expect }) => {
    const server = await startServer(says('before'), says('after'), says('restart'), says('main'));
    const home = makeHome({ provider: { kind: 'openai', model: 'm', baseURL: server.url } });
    const daemon = await start(home);
    const path = '/v1/providers/openai/accounts';
    const { id } = await daemon.api.call<{ id: string }>('POST', path, { action: 'add', label: 'Work', value: FIRST });
    await daemon.api.call('POST', path, { action: 'default', id });
    const session = await Session.create(daemon.api);
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(FIRST);
    await daemon.api.call('POST', path, { action: 'replace', id, value: SECOND });
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
    await save(daemon.api, 'openai', FIRST);
    await daemon.kill('SIGTERM');
    const restarted = await start(home);
    const next = await Session.create(restarted.api);
    expect(await ask(restarted.api, next)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
    expect(await ask(restarted.api, next, { provider: 'openai', account: 'primary' })).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(FIRST);
  });

  it.for(PROVIDERS)('isolates $kind accounts, defaults and explicit selections across restarts', async ({ kind, answer, config, keyName }, { expect }) => {
    const server = await startServer(answer(SECOND), answer('main'), answer('other'));
    const home = makeHome({ provider: { kind, baseURL: addressOf(kind, server), model: 'same-model', ...config } });
    const env = kind === 'anthropic' ? { ANTHROPIC_CUSTOM_HEADERS: `X-Api-Key: ${FIRST}\nAuthorization: Bearer ${FIRST}` } : { [keyName]: FIRST };
    const first = await start(home, env);
    const path = '/v1/providers/' + kind + '/accounts';
    const add = { action: 'add', label: 'Work', value: SECOND };
    const { id } = await first.api.call<{ id: string }>('POST', path, add);
    expect(filesWith(home, SECOND)).toEqual([]);
    await expect(first.api.call('POST', path, { ...add, label: ' WORK ' })).rejects.toThrow('different name');
    await first.api.call('POST', path, { action: 'default', id });
    await first.api.call('POST', path, { action: 'rename', id, label: 'Office' });
    await first.kill('SIGTERM');
    expectPrivateFile(join(home.path, 'secrets.json'));
    const daemon = await start(home, env);
    const session = await Session.create(daemon.api);
    const selection = { provider: kind, model: 'same-model' };
    expect(await ask(daemon.api, session)).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
    expect(await session.reply()).not.toContain(SECOND);
    expect(await ask(daemon.api, session, { ...selection, account: 'primary' })).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(FIRST);
    await daemon.api.call('POST', path, { action: 'default', id: 'primary' });
    expect(await ask(daemon.api, session, { ...selection, account: id })).toMatchObject({ status: 'completed' });
    expect(keySent(server)).toBe(SECOND);
    if (kind === 'anthropic') {
      expect(server.received.map(({ headers }) => headers.authorization)).toEqual([`Bearer ${SECOND}`, `Bearer ${FIRST}`, `Bearer ${SECOND}`]);
      expect(server.received.map(({ headers }) => headers['x-api-key'])).toEqual([undefined, FIRST, undefined]);
    }
    const overview = JSON.stringify(await daemon.api.call('GET', '/v1/providers'));
    expect(overview).toContain('Office');
    expect(overview).not.toContain(SECOND);
    await daemon.api.call('POST', path, { action: 'remove', id });
    expect(await ask(daemon.api, session, { ...selection, account: id })).toMatchObject({ status: 'failed', reason: expect.stringContaining('no longer available') });
    expect(JSON.stringify(saved(home))).not.toContain(SECOND);
  });
});

it('keeps completed conversation excerpts within the provider account that answered', async ({ expect }) => {
  const server = await startServer(says('personal answer'), says('office answer'), says('another answer'));
  const home = makeHome({ provider: { kind: 'openai', baseURL: server.url, model: 'same-model' } });
  const { api } = await start(home, { OPENAI_API_KEY: FIRST });
  const chat = await Session.create(api);
  const send = async (turnId: string, text: string) => {
    await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId, text });
    await chat.settled();
    return JSON.stringify(server.received.at(-1)?.body);
  };
  await send('home', 'personal question');
  const path = '/v1/providers/openai/accounts';
  const { id } = await api.call<{ id: string }>('POST', path, { action: 'add', label: 'Office', value: SECOND });
  await api.call('POST', path, { action: 'default', id });
  expect(await send('office', 'office question')).not.toMatch(/personal question|personal answer/);
  expect(keySent(server)).toBe(SECOND);
  await api.call('POST', path, { action: 'default', id: 'primary' });
  const body = await send('home-again', 'personal follow-up');
  expect(body).toContain('personal answer');
  expect(body).not.toMatch(/office question|office answer/);
  expect(keySent(server)).toBe(FIRST);
});
