import { ordinary } from './review-fixture.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, it, onTestFinished, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { Config } from '../src/config.js';
import { McpServers } from '../src/mcp.js';
import type { Connectors } from '../src/mcp/connectors.js';
import { MAX_RESPONSE_BYTES } from '../src/mcp/fetch.js';
import { presets, type Preset } from '../src/mcp/presets.js';
import { FakeProvider } from '../src/fake.js';
import type { Provider } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { call, expectPrivateFile, makeHome, mcpArgs, mcpProcesses, root, runCli, Session, spawnDaemon, startInProcess, until, type Home } from './helpers.js';
import { MockHttpMcp, STRAY_TOKEN } from './mock-http-mcp.js';
import { startServer } from './model-server.js';

type View = ReturnType<Connectors['view']>;
type Overview = ReturnType<Connectors['overview']>;

const KEY = 'mock-stdio-key-5f1c9a';
const TOKEN = 'mock-http-token-8d2e7b';

const stdio = (more: Record<string, unknown> = {}) => ({
  type: 'stdio',
  command: process.execPath,
  args: mcpArgs(join(root, 'test/mock-stdio-mcp.mjs')),
  env: { MOCK_MODE: 'quiet' },
  secretEnv: { MOCK_KEY: KEY },
  ...more,
});

const overview = (api: ApiClient) => api.call<Overview>('GET', '/v1/connectors');
const patch = async (api: ApiClient, name: string, body: unknown) => (await api.call<{ connector: View }>('PATCH', `/v1/connectors/${name}`, body)).connector;
const login = async (api: ApiClient, name: string) => (await api.call<{ connector: View }>('POST', `/v1/connectors/${name}/login`)).connector;

const settled = (api: ApiClient, name: string) =>
  until(`${name} to settle`, async () => {
    const view = (await overview(api)).connectors.find((connector) => connector.name === name);
    return view && view.status !== 'connecting' && view;
  });

async function add(api: ApiClient, body: unknown): Promise<View> {
  const { connector } = await api.call<{ connector: View }>('POST', '/v1/connectors', body);
  return settled(api, connector.name);
}

async function callbackOf(view: View): Promise<string> {
  const response = await fetch(view.login?.url ?? '', { redirect: 'manual' });
  return response.headers.get('location') ?? '';
}

async function signIn(api: ApiClient, name: string): Promise<View> {
  await fetch(await callbackOf(await login(api, name)));
  return settled(api, name);
}

const LOST_HINTS = ['as a write', 'as read-only and as a write', 'not at all'] as const;
const withoutHint = (tools: MockHttpMcp['tools'], listed: (typeof LOST_HINTS)[number]) => {
  if (listed === 'not at all') return tools.filter(({ name }) => name !== 'read_note');
  const writes = tools.map((tool) => ({ ...tool, annotations: { readOnlyHint: false } }));
  return listed === 'as a write' ? writes : [...tools, ...writes];
};

const saved = (home: Home) => readFileSync(join(home.path, 'secrets.json'), 'utf8');

// Exercise reconnects and revocations after the reviewer has approved the initial reads.
function reviewReads(): Provider {
  const fake = new FakeProvider();
  let remaining = 2;
  return { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    if (request.allowTools || !request.messages[0]?.content.some(block => block.type === 'text' && block.text.includes('"action":{"name":"mcp__notes__read_note"')) || remaining-- <= 0) return reply;
    return { ...reply, content: [{ type: 'text', text: JSON.stringify(ordinary) }] };
  } };
}

async function startWithOAuth(setup: Parameters<typeof MockHttpMcp.start>[0] = {}, secrets: Record<string, string> = {}, provider?: Provider) {
  const mock = await MockHttpMcp.start({ wanted: 'oauth', ...setup });
  const home = makeHome({}, secrets);
  const { api, daemon } = await startInProcess(home, provider);
  await add(api, { name: 'notes', server: { type: 'http', url: mock.url, auth: { type: 'oauth' } } });
  return { mock, home, api, daemon };
}

async function startUnlisted() {
  const { mock, api } = await startWithOAuth({ sessions: false, streams: true }, {}, reviewReads());
  await signIn(api, 'notes');
  await until('the stream to open', () => mock.streamsOpened === 1);
  await patch(api, 'notes', { safe: { read_note: true } });
  const session = await Session.create(api);
  mock.callStatus = 500;
  await session.send(call('mcp__notes__write_note', {}));
  await session.approveAll();
  mock.callStatus = 200;
  let release = () => {};
  mock.refreshGate = new Promise((resolve) => (release = resolve));
  mock.expireAccessToken();
  return { mock, session, release };
}

async function startCall(api: ApiClient, mock: MockHttpMcp) {
  let answer = () => {};
  mock.callGate = new Promise((resolve) => (answer = resolve));
  const session = await Session.create(api);
  await session.send(call('mcp__notes__write_note', {}));
  const running = session.approveAll();
  await until('the call to arrive', () => mock.calls.length === 1);
  return async () => {
    answer();
    await running;
    return session.results();
  };
}

describe.concurrent('connecting', () => {
  it('starts a local server, lists its tools and runs one from chat', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: stdio() });
    expect(view).toMatchObject({ status: 'connected', error: null, toolCount: 4, enabled: true, preset: null });
    expect(view.server).toEqual({ type: 'stdio', command: process.execPath, args: stdio().args, env: ['MOCK_MODE'], secretEnv: ['MOCK_KEY'] });

    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'ok', output: 'the note was changed' }]);
  });

  it('reaches a remote server, lists its tools and runs one from chat', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'connected', toolCount: 3, server: { type: 'http', url: mock.url, auth: { type: 'none' } } });
    expect(view.tools).toContainEqual({ name: 'read_note', description: 'Reads the note.', readOnly: true, safe: false });

    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
  });

  it('sends a bearer token, or a token in the header that the server names', async ({ expect }) => {
    const bearer = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: `Bearer ${TOKEN}` } });
    const custom = await MockHttpMcp.start({ wanted: { header: 'X-Api-Key', value: TOKEN } });
    const { api } = await startInProcess(makeHome());
    const [one, two] = await Promise.all([
      add(api, { name: 'one', server: { type: 'http', url: bearer.url, auth: { type: 'token', token: TOKEN } } }),
      add(api, { name: 'two', server: { type: 'http', url: custom.url, auth: { type: 'token', header: 'X-Api-Key', token: TOKEN } } }),
    ]);
    expect(one).toMatchObject({ status: 'connected', server: { auth: { type: 'token', header: 'Authorization', hasToken: true } } });
    expect(two).toMatchObject({ status: 'connected', server: { auth: { type: 'token', header: 'X-Api-Key', hasToken: true } } });
  });

  it('asks for a new token when the server refuses the saved one', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: 'Bearer something-else' } });
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url, auth: { type: 'token', token: TOKEN } } });
    expect(view).toMatchObject({ status: 'needs_sign_in', toolCount: null, error: expect.stringContaining('refused the token') });
  });

  it('finds out by itself that a server needs a sign-in, and connects after it', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ wanted: 'oauth' });
    const home = makeHome();
    const { api } = await startInProcess(home);
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'needs_sign_in', error: expect.stringContaining('sign in'), server: { url: mock.url, auth: { type: 'oauth', hasClient: false, signedIn: false } } });
    expect(mock.registrations).toBe(0);
    expect(saved(home)).toContain('"oauth"');
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 3, server: { auth: { signedIn: true } } });
  });

  it('reports a server that it cannot reach or start, and keeps running', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const [remote, local] = await Promise.all([
      add(api, { name: 'remote', server: { type: 'http', url: 'http://127.0.0.1:9/mcp' } }),
      add(api, { name: 'local', server: stdio({ command: '/nowhere/mcp-server' }) }),
    ]);
    expect(remote).toMatchObject({ status: 'error', toolCount: null });
    expect(local).toMatchObject({ status: 'error', toolCount: null, error: expect.stringContaining('ENOENT') });

    const session = await Session.create(api);
    await session.send(call('read_file', { path: 'missing.txt' }));
    expect((await session.view()).status).toBe('idle');
  });

  it('connects again after the remote server forgets the session', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const session = await Session.create(api);
    mock.loseSession();
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['write_note']);
    expect(await session.results()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
  });

  it.for([
    [404, true],
    [404, false],
    [307, true],
    [308, false],
  ] as const)('does not repeat an approved call that the server answers with %s (sessions: %s)', async ([status, sessions], { expect }) => {
    const mock = await MockHttpMcp.start({ sessions });
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    mock.callStatus = status;
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['write_note']);
    expect((await session.results())[0]?.status).toBe('error');
  });

  it('does not repeat a call that the user approved, even if the tool is safe', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    await patch(api, 'notes', { safe: { read_note: true } });
    mock.callStatus = 404;
    const session = await Session.create(api);
    await session.send(call('mcp__notes__read_note', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['read_note']);
    expect((await session.results())[0]?.status).toBe('error');
  });

  it('names the new address of a server that moved', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: new URL('/moved', mock.url).href } });
    expect(view).toMatchObject({ status: 'error', toolCount: null, error: `the server moved to ${mock.url}; add it again with that address` });
  });

  it('keeps the answer of a running call when another call finds the session lost', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome(), reviewReads());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    // Writes to one server serialize. A reviewed, read-only call can reconnect during the write.
    await patch(api, 'notes', { safe: { read_note: true } });
    const [first, second] = [await Session.create(api), await Session.create(api)];
    let answer = () => {};
    mock.callGate = new Promise((resolve) => (answer = resolve));
    const waiting = await first.send(call('mcp__notes__write_note', {}));
    await first.decide(waiting.approvals[0]?.callId ?? '', 'approve');
    await until('the first call to arrive', () => mock.calls.length === 1);
    mock.loseSession();
    mock.callGate = Promise.resolve();
    try {
      expect((await second.send(call('mcp__notes__read_note', {}))).approvals).toEqual([]);
    } finally {
      answer();
    }
    await first.settled();
    expect(mock.calls).toEqual(['write_note', 'read_note']);
    expect(await second.results()).toEqual([{ status: 'ok', output: 'read_note ran' }]);
    expect(await first.results()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
  });

  it('keeps a running call when the connector is turned on again', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const finish = await startCall(api, mock);
    expect(await patch(api, 'notes', { enabled: true })).toMatchObject({ status: 'connected', toolCount: 3 });
    expect(await finish()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
    expect(mock.calls).toEqual(['write_note']);
  });

  it('shows an error while the network is down, and connects again with the next call', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const session = await Session.create(api);
    mock.down = true;
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', toolCount: null, error: expect.stringContaining('fetch failed') });
    mock.down = false;
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['write_note']);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 3, error: null });
  });

  it('gives up on a server that stops answering halfway through the connect', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ silentOn: 'notifications/initialized' });
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'error', error: expect.stringContaining('was not ready') });
  });

  it('gives up on a server that never lists its tools', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ silentOn: 'tools/list' });
    const { api } = await startInProcess(makeHome());
    const started = Date.now();
    expect(await add(api, { name: 'notes', server: { type: 'http', url: mock.url } })).toMatchObject({ status: 'error', toolCount: null });
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it('stops without waiting for a server that does not answer', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ silentOn: 'notifications/initialized' });
    const { api, daemon } = await startInProcess(makeHome());
    await api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url } });
    const started = Date.now();
    await daemon.stop();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('refuses an answer that is too large', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ tools: [{ name: 'read_note', description: 'x'.repeat(MAX_RESPONSE_BYTES) }] });
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'error', tools: [], error: expect.stringContaining(`more than ${MAX_RESPONSE_BYTES} bytes`) });
  });

  it('refuses a tool list that never ends', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ endless: true, tools: [{ name: 'read_note', description: 'x'.repeat(1024 * 1024) }] });
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'error', error: expect.stringContaining('the tool list is larger than') });
  });

  it('measures a tool list in bytes', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ tools: [{ name: 'read_note', description: '€'.repeat(1_500_000) }] });
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect(view).toMatchObject({ status: 'error', error: expect.stringContaining('the tool list is larger than') });
  });

  it('gives connecting and listing one time limit together', async ({ expect }) => {
    const server = { command: process.execPath, args: mcpArgs(join(root, 'test/mock-stdio-mcp.mjs')), env: { MOCK_MODE: 'slow' }, timeoutMs: 3_500 };
    const { api, log } = await spawnDaemon(makeHome({ mcpServers: { slow: server } }));
    await (await Session.create(api)).send('hello');
    const line = await until('the server to be left out', () => log.find((one) => one.includes('its tools are left out')));
    expect(line).toContain('was not ready within 3500 ms');
  });

  it.sequential('does not report a tool list that arrives after the time limit', async ({ expect, onTestFinished }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    const remote = new McpServer({ name: 'late', version: '1.0.0' }, { capabilities: { tools: {} } });
    let answer: (() => void) | undefined;
    remote.server.setRequestHandler(ListToolsRequestSchema, () => new Promise((resolve) => {
      answer = () => resolve({ tools: [] });
    }));
    const [near, far] = InMemoryTransport.createLinkedPair();
    await remote.connect(far);
    // The remote has already committed to answering, even if the client cancels.
    const send = near.send.bind(near);
    near.send = async (message, options) => {
      if ('method' in message && message.method === 'notifications/cancelled') return;
      await send(message, options);
    };

    const reports: string[] = [];
    const servers = new McpServers({ config: { mcpServers: {} } as Config, secrets: new Secrets({}), log: { info() {}, error() {} }, wasApproved: () => false });
    onTestFinished(() => servers.close());
    servers.put('late', {
      timeoutMs: 1_000, connectTimeoutMs: 1_000, isSafe: () => false,
      open: () => {
        // The shared deadline must expire before the SDK's separate request timeout.
        vi.advanceTimersByTime(600);
        return near;
      },
      listed: () => reports.push('listed'),
      failed: (error) => reports.push(String(error)),
    });
    const listing = servers.list('late');
    const reply = await until('the tools/list request', () => answer, 2_000);
    const sent = vi.spyOn(far, 'send');
    onTestFinished(() => sent.mockRestore());
    vi.advanceTimersByTime(400);
    expect(await listing).toEqual([]);
    expect(reports).toEqual([expect.stringContaining('not ready within 1000 ms')]);
    reply();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sent.mock.calls.map(([message]) => message)).toMatchObject([{ result: { tools: [] } }]);
    expect(reports).toEqual([expect.stringContaining('not ready within 1000 ms')]);
  });

  it('skips an output schema that takes too long to check', async ({ expect }) => {
    const outputSchema = { type: 'object', properties: { text: { type: 'string', pattern: '^(a+)+$' } } };
    const mock = await MockHttpMcp.start({ tools: [{ name: 'read_note', description: 'Reads the note.', outputSchema }], structuredContent: { text: `${'a'.repeat(32)}!` } });
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__read_note', {}));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'ok', output: 'read_note ran' }]);
  });

  it('connects saved connectors again when the daemon restarts, even after a crash', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    await add(first.api, { name: 'notes', server: stdio() });
    await first.kill();
    const second = await spawnDaemon(home);
    expect(await settled(second.api, 'notes')).toMatchObject({ status: 'connected', toolCount: 4 });
    expect(mcpProcesses(home)).toHaveLength(1);
  });

  it('shows when a local server ends, and starts it again for the next call', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: stdio() });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__crash', {}));
    await session.approveAll();
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', error: expect.stringContaining('closed') });
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect((await session.results()).at(-1)).toEqual({ status: 'ok', output: 'the note was changed' });
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected' });
  });
});

describe('the time limit of a request', () => {
  it('ends a request that the remote server never answers', async ({ expect }) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits: AbortController[] = [];
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      if (ms !== 60_000) return timeout(ms);
      const limit = new AbortController();
      limits.push(limit);
      return limit.signal;
    });
    onTestFinished(() => spy.mockRestore());
    const mock = await MockHttpMcp.start({ silentOn: 'tools/list' });
    const { api } = await startInProcess(makeHome());
    await api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url } });
    await until('the request to arrive', () => mock.unanswered === 1);
    for (const limit of limits) limit.abort(new Error('the time is up'));
    await until('the request to end', () => mock.unanswered === 0);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', toolCount: null, error: expect.stringContaining('the time is up') });
  });

  it('never sends a call that ran out of time while it waited for a renewal', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ sessions: false });
    await signIn(api, 'notes');
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    const { length: issued } = mock.issued;
    mock.expireAccessToken();
    const wait = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...args: []) => wait(work, ms === 60_000 ? 500 : ms, ...args)) as typeof setTimeout);
    onTestFinished(() => spy.mockRestore());
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringContaining('timed out') }]);
    spy.mockRestore();
    release();
    await until('the new token', () => mock.issued.length > issued);
    await session.send(call('mcp__notes__show_headers', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['show_headers']);
  });

  it('never asks for a tool list after the time for it is up', async ({ expect }) => {
    const { mock, session, release } = await startUnlisted();
    const { lists, issued: { length: issued } } = mock;
    const wait = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...args: []) => wait(work, ms === 15_000 ? 500 : ms, ...args)) as typeof setTimeout);
    onTestFinished(() => spy.mockRestore());
    await session.send(call('mcp__notes__read_note', {}));
    expect((await session.results())[1]).toMatchObject({ status: 'error', output: expect.stringContaining('not ready within') });
    spy.mockRestore();
    release();
    await until('the new token', () => mock.issued.length > issued);
    await session.send(call('mcp__notes__read_note', {}));
    expect(mock.lists).toBe(lists + 1);
    expect(mock.calls).toEqual(['write_note', 'read_note']);
  });
});

describe('a renewal that ends after a newer sign-in', () => {
  it('does not shorten the time that the newer tokens stay hidden', async ({ expect }) => {
    const { mock, home, api } = await startWithOAuth();
    mock.acceptsOldRefreshTokens = true;
    await signIn(api, 'notes');
    const session = await Session.create(api);
    const write = async () => {
      mock.expireAccessToken();
      await session.send(call('mcp__notes__write_note', {}));
      await session.approveAll();
    };
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    const writing = write();
    await until('the renewal to start', () => mock.refreshes === 1);
    await signIn(api, 'notes');
    mock.refreshGate = Promise.resolve();
    mock.expireAccessToken();
    const other = await Session.create(api);
    await other.send(call('mcp__notes__write_note', {}));
    await other.approveAll();
    const [token = ''] = mock.issued.slice(-2);
    release();
    await writing;

    const now = performance.now.bind(performance);
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now() + 180_000);
    onTestFinished(() => spy.mockRestore());
    for (let turn = 0; turn < 8; turn++) await signIn(api, 'notes');
    writeFileSync(join(home.workspace, 'token.txt'), token);
    await session.send(call('read_file', { path: 'token.txt' }));
    const last = (await session.results()).at(-1);
    expect(last?.output).toContain('[redacted:connector notes]');
    expect(last?.output).not.toContain(token);
  });
});

describe.concurrent('signing in with OAuth', () => {
  it('registers, signs in through the browser callback and connects', async ({ expect }) => {
    const { mock, home, api } = await startWithOAuth();
    expect(await settled(api, 'notes')).toMatchObject({ status: 'needs_sign_in', server: { auth: { type: 'oauth', signedIn: false } } });
    const waiting = await login(api, 'notes');
    expect(waiting.login).toMatchObject({ state: 'pending', error: null });

    const page = await fetch(await callbackOf(waiting));
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 3, login: null, server: { auth: { signedIn: true, hasClient: false } } });

    const [asked] = mock.authorizeRequests;
    expect(asked?.searchParams.get('scope')).toBe('notes');
    expect(asked?.searchParams.get('code_challenge_method')).toBe('S256');
    expect(asked?.searchParams.get('redirect_uri')).toBe((await overview(api)).redirectUrl);
    expect(saved(home)).toContain(mock.issued[0]);
  });

  it('signs in with the client that the user made, without registering one', async ({ expect }) => {
    const client = { id: 'my-client', secret: 'mock-client-secret-77aa' };
    const mock = await MockHttpMcp.start({ wanted: 'oauth', client });
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url, auth: { type: 'oauth', clientId: client.id, clientSecret: client.secret, scope: 'notes.read' } } });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected', server: { auth: { hasClient: true, signedIn: true } } });
    expect(mock.registrations).toBe(0);
    expect(mock.authorizeRequests[0]?.searchParams.get('scope')).toBe('notes.read');
  });

  it('finishes from a pasted address when the browser cannot reach the daemon', async ({ expect }) => {
    const { api } = await startWithOAuth();
    const callbackUrl = await callbackOf(await login(api, 'notes'));
    await api.call('POST', '/v1/connectors/notes/login/code', { callbackUrl });
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected' });
  });

  it('refuses a callback with the wrong state, and a callback that was already used', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    const callback = await callbackOf(await login(api, 'notes'));
    const forged = new URL(callback);
    forged.searchParams.set('state', 'guessed');
    expect((await fetch(forged)).status).toBe(400);
    expect(mock.issued).toEqual([]);
    expect((await fetch(callback)).status).toBe(200);
    expect((await fetch(callback)).status).toBe(400);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected' });
  });

  it('refuses a callback after the sign-in is cancelled or the connector is removed', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    const cancelled = await callbackOf(await login(api, 'notes'));
    await api.call('POST', '/v1/connectors/notes/login/cancel');
    expect((await fetch(cancelled)).status).toBe(400);
    const removed = await callbackOf(await login(api, 'notes'));
    await api.call('DELETE', '/v1/connectors/notes');
    expect((await fetch(removed)).status).toBe(400);
    expect(mock.issued).toEqual([]);
  });

  it('shows why a sign-in failed, and lets the user start again', async ({ expect }) => {
    const { api } = await startWithOAuth();
    const denied = new URL(await callbackOf(await login(api, 'notes')));
    denied.searchParams.delete('code');
    denied.searchParams.set('error', 'access_denied');
    expect((await fetch(denied)).status).toBe(400);
    expect((await settled(api, 'notes')).login).toEqual({ state: 'failed', url: null, error: expect.stringContaining('access_denied') });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected' });
  });

  it('renews an access token once when several calls find it refused', async ({ expect }) => {
    const { mock, api, home } = await startWithOAuth();
    await signIn(api, 'notes');
    mock.expireAccessToken();
    const sessions = await Promise.all([Session.create(api), Session.create(api), Session.create(api)]);
    await Promise.all(sessions.map(async (session) => {
      await session.send(call('mcp__notes__write_note', {}));
      await session.approveAll();
    }));
    expect(mock.calls).toEqual(['write_note', 'write_note', 'write_note']);
    expect(mock.refreshes).toBe(1);
    expect(saved(home)).toContain(mock.issued[2]);
    expect(saved(home)).not.toContain(mock.issued[0]);
  });

  it('renews an access token before it expires', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ tokenLifetime: 4 });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected' });
    await sleep(2_200);
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.refreshes).toBeGreaterThan(0);
    expect(mock.refusals).toBe(0);
  });

  it('runs many calls with a short access token', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ tokenLifetime: 30 });
    await signIn(api, 'notes');
    const session = await Session.create(api);
    for (let turn = 0; turn < 15; turn++) {
      await session.send(call('mcp__notes__write_note', {}));
      await session.approveAll();
    }
    expect(mock.calls).toHaveLength(15);
    expect(mock.refreshes).toBeLessThan(5);
  });

  it('stops renewing for a while when the server refuses each new token', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    await signIn(api, 'notes');
    mock.acceptsTokens = false;
    for (let turn = 0; turn < 25; turn++) {
      await patch(api, 'notes', { enabled: false });
      await patch(api, 'notes', { enabled: true });
      await settled(api, 'notes');
    }
    expect(mock.refreshes).toBe(20);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', error: expect.stringContaining('too many new tokens') });
  });

  it('uses a short access token as it is when the server gives no refresh token', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ tokenLifetime: 30, givesRefreshTokens: false });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 3 });
    expect(mock.refreshes).toBe(0);
  });

  it('renews only at the address where the user signed in', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    await signIn(api, 'notes');
    mock.tokenPath = '/somewhere-else';
    mock.expireAccessToken();
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.refreshes).toBe(1);
    expect(await session.results()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
  });

  it('renews at the same address when the server described no sign-in addresses before', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ describesSignIn: false });
    await signIn(api, 'notes');
    Object.assign(mock, { describesSignIn: true, tokenPath: '/somewhere-else' });
    mock.expireAccessToken();
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.refreshes).toBe(1);
    expect(await session.results()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
  });

  it.for([false, true])('keeps a new sign-in when an older renewal is refused after it (same credentials again: %s)', async (repeatsCredentials, { expect }) => {
    const { mock, api, home } = await startWithOAuth();
    mock.repeatsCredentials = repeatsCredentials;
    await signIn(api, 'notes');
    const session = await Session.create(api);
    const waiting = await session.send(call('mcp__notes__write_note', {}));
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => {
      release = resolve;
    });
    mock.refresh = 'refused';
    mock.expireAccessToken();
    await session.decide(waiting.approvals[0]?.callId ?? '', 'approve');
    await until('the renewal to start', () => mock.refreshes === 1);
    await signIn(api, 'notes');
    release();
    await session.settled();
    expect(saved(home)).toContain(mock.issued[2]);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected', server: { auth: { signedIn: true } } });
  });

  it('keeps a running call during a new sign-in', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    await signIn(api, 'notes');
    const finish = await startCall(api, mock);
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 3 });
    expect(await finish()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
    expect(mock.calls).toEqual(['write_note']);
  });

  it('sends a safe call on a new sign-in when the connection of the old one reports other tools', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ streams: true }, {}, reviewReads());
    await signIn(api, 'notes');
    await until('the first stream to open', () => mock.streamsOpened === 1);
    await patch(api, 'notes', { safe: { read_note: true } });
    const finish = await startCall(api, mock);
    await signIn(api, 'notes');
    await until('the second stream to open', () => mock.streamsOpened === 2);
    const session = await Session.create(api);
    await session.send('hello');
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    mock.expireAccessToken();
    await session.post(call('mcp__notes__read_note', {}));
    await until('the renewal to start', () => mock.refreshes === 1);
    mock.reportChangedTools(0);
    await sleep(100);
    release();
    expect(await finish()).toEqual([{ status: 'ok', output: 'write_note ran' }]);
    await session.settled();
    expect(await session.results()).toEqual([{ status: 'ok', output: 'read_note ran' }]);
  });

  it('does not send a refused call again with the token of a newer sign-in', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ sessions: false });
    await signIn(api, 'notes');
    const session = await Session.create(api);
    const waiting = await session.send(call('mcp__notes__write_note', {}));
    let refuse = () => {};
    mock.refusalGate = new Promise((resolve) => (refuse = resolve));
    mock.expireAccessToken();
    await session.decide(waiting.approvals[0]?.callId ?? '', 'approve');
    await until('the call to arrive', () => mock.refusals === 1);
    await signIn(api, 'notes');
    refuse();
    await session.settled();
    expect(mock.calls).toEqual([]);
    expect(mock.refreshes).toBe(0);
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringContaining('changed') }]);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected' });
  });

  it('uses the tool list of an older connection only for calls on that connection', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({}, {}, reviewReads());
    await signIn(api, 'notes');
    await patch(api, 'notes', { safe: { read_note: true } });
    const [write, read] = [await Session.create(api), await Session.create(api)];
    await read.send('hello');
    const waiting = await write.send(call('mcp__notes__write_note', {}));
    const { tools, lists } = mock;
    let answer = () => {};
    mock.listGate = new Promise((resolve) => (answer = resolve));
    mock.tools = tools.map((tool) => ({ ...tool, annotations: { readOnlyHint: false } }));
    await write.decide(waiting.approvals[0]?.callId ?? '', 'approve');
    await until('the old list to be asked for', () => mock.lists === lists + 1);
    await read.post(call('mcp__notes__read_note', {}));
    await until('the safe call to start', async () => (await read.events()).some(({ kind }) => kind === 'tool_started'));
    Object.assign(mock, { tools, listGate: Promise.resolve() });
    await signIn(api, 'notes');
    answer();
    await Promise.all([write.settled(), read.settled()]);
    expect(await read.results()).toEqual([{ status: 'error', output: expect.stringContaining('now needs approval') }]);
    expect((await settled(api, 'notes')).tools).toContainEqual(expect.objectContaining({ name: 'read_note', readOnly: true, safe: true }));
  });

  it.for(['none', 'bare'] as const)('reads the sign-in address from a server that names it only when it refuses a POST (GET refusal: %s)', async (getRefusal, { expect }) => {
    const { mock, api } = await startWithOAuth();
    Object.assign(mock, { getRefusal, resourcePath: '/elsewhere' });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected' });
    expect(mock.visited).toContain('/elsewhere');
    expect(mock.authorizeRequests[0]?.searchParams.get('scope')).toBe('notes');
  });

  it.for([
    ['no scope', 'moved'],
    ['no scope', 'cut off'],
    ['none', 'moved'],
    ['none', 'cut off'],
  ] as const)('signs in with what it knows when the search for more fails (GET refusal: %s, POST: %s)', async ([getRefusal, postRefusal], { expect }) => {
    const { mock, api } = await startWithOAuth();
    Object.assign(mock, { getRefusal, postRefusal, ...(getRefusal === 'no scope' && { resourcePath: '/elsewhere' }) });
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected' });
    expect(mock.visited.includes('/elsewhere')).toBe(getRefusal === 'no scope');
  });

  it.for(['before', 'after'] as const)('never sends a write that was stopped while it waited for a renewal %s the first try', async (when, { expect }) => {
    const { mock, api } = await startWithOAuth({ sessions: false, ...(when === 'before' && { tokenLifetime: 2 }) });
    await signIn(api, 'notes');
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    const { refreshes, issued: { length: issued } } = mock;
    if (when === 'after') mock.expireAccessToken();
    else await sleep(1_100);
    const running = session.approveAll();
    await until('the renewal to start', () => mock.refreshes > refreshes);
    expect(mock.refusals).toBe(when === 'after' ? 1 : 0);
    expect(await api.call('POST', `/v1/sessions/${session.id}/stop`)).toEqual({ result: 'stopped' });
    await running;
    release();
    await until('the new token', () => mock.issued.length > issued);
    await sleep(300);
    expect(mock.calls).toEqual([]);
    mock.refreshGate = Promise.resolve();
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect(mock.calls).toEqual(['write_note']);
  });

  describe.each(['before', 'after'] as const)('while a safe call waits for a renewal %s the first try', (when) => {
    it.for([
      ['the user makes the tool ask again', 'now needs approval'],
      ['the user makes the tool ask again, then allows it', 'now needs approval'],
      ['the user makes another tool ask again', null],
      ['the user turns the connector off', 'Connection closed'],
      ['the user disconnects it', 'Connection closed'],
      ['the server reports other tools', 'changed its tools'],
      ['nothing changes', null],
    ] as const)('sends the call only if nothing changed (%s)', async ([change, refusal], { expect }) => {
      const tools = ['read_note', 'read_more'].map((name) => ({ name, description: '', annotations: { readOnlyHint: true } }));
      const { mock, api } = await startWithOAuth({ sessions: false, streams: true, tools, ...(when === 'before' && { tokenLifetime: 2 }) }, {}, reviewReads());
      await signIn(api, 'notes');
      await until('the stream to open', () => mock.streamsOpened === 1);
      await patch(api, 'notes', { safe: { read_note: true, read_more: true } });
      const session = await Session.create(api);
      await session.send('hello');
      let release = () => {};
      mock.refreshGate = new Promise((resolve) => (release = resolve));
      const { refreshes, issued: { length: issued } } = mock;
      if (when === 'after') mock.expireAccessToken();
      else await sleep(1_100);
      await session.post(call('mcp__notes__read_note', {}));
      await until('the renewal to start', () => mock.refreshes > refreshes);
      expect(mock.refusals).toBe(when === 'after' ? 1 : 0);
      if (change.startsWith('the user makes the tool ask again')) await patch(api, 'notes', { safe: { read_note: false } });
      if (change.endsWith('then allows it')) await patch(api, 'notes', { safe: { read_note: true } });
      if (change === 'the user makes another tool ask again') await patch(api, 'notes', { safe: { read_more: false } });
      if (change === 'the user turns the connector off') await patch(api, 'notes', { enabled: false });
      if (change === 'the user disconnects it') await api.call('DELETE', '/v1/connectors/notes');
      if (change === 'the server reports other tools') mock.reportChangedTools();
      await sleep(100);
      release();
      await until('the new token', () => mock.issued.length > issued);
      await session.settled();
      expect(await session.results()).toEqual([refusal === null ? { status: 'ok', output: 'read_note ran' } : { status: 'error', output: expect.stringContaining(refusal) }]);
      expect(mock.calls).toEqual(refusal === null ? ['read_note'] : []);
    });
  });

  it('does not send a safe call if the server reports other tools while the tool list before it waits for a renewal', async ({ expect }) => {
    const { mock, session, release } = await startUnlisted();
    await session.post(call('mcp__notes__read_note', {}));
    await until('the renewal to start', () => mock.refreshes === 1);
    mock.reportChangedTools();
    await sleep(100);
    release();
    await session.settled();
    expect((await session.results())[1]).toEqual({ status: 'error', output: expect.stringContaining('changed its tools') });
    expect(mock.calls).toEqual(['write_note']);
  });

  it.for(['asks again', 'is changed by the server'] as const)('sends a call that the user approved, even if the tool %s during a renewal', async (change, { expect }) => {
    const { mock, api } = await startWithOAuth({ sessions: false, streams: true });
    await signIn(api, 'notes');
    await until('the stream to open', () => mock.streamsOpened === 1);
    await patch(api, 'notes', { safe: { read_note: true } });
    const session = await Session.create(api);
    const waiting = await session.send(call('mcp__notes__read_note', {}));
    expect(waiting.approvals).toMatchObject([{ reason: expect.stringContaining('I could not verify this action.') }]);
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    mock.expireAccessToken();
    const running = session.approveAll();
    await until('the renewal to start', () => mock.refreshes === 1);
    if (change === 'asks again') await patch(api, 'notes', { safe: { read_note: false } });
    else mock.reportChangedTools();
    await sleep(100);
    release();
    await running;
    expect(await session.results()).toEqual([{ status: 'ok', output: 'read_note ran' }]);
    expect(mock.calls).toEqual(['read_note']);
  });

  it('follows a redirect of the sign-in only to an address that it may use', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    const described = '/.well-known/oauth-authorization-server';
    const { port } = new URL(mock.url);
    mock.redirects = { [described]: `http://0.0.0.0:${port}/stray` };
    await expect(login(api, 'notes')).rejects.toThrow('not https');
    expect(mock.visited).not.toContain('/stray');
    mock.redirects = { [described]: described };
    await expect(login(api, 'notes')).rejects.toThrow('too many times');
    mock.redirects = { '/.well-known/oauth-protected-resource/mcp': '/described' };
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected' });
    expect(mock.visited).toContain('/described');
  });

  it('saves nothing after the daemon stops', async ({ expect }) => {
    const { mock, home, api, daemon } = await startWithOAuth();
    let release = () => {};
    mock.codeGate = new Promise((resolve) => (release = resolve));
    const finish = fetch(await callbackOf(await login(api, 'notes'))).catch(() => null);
    await until('the sign-in to arrive', () => mock.codesReceived === 1);
    await daemon.stop();
    const next = await startInProcess(home);
    await add(next.api, { name: 'later', server: stdio() });
    release();
    await finish;
    await sleep(500);
    expect(Object.keys(JSON.parse(saved(home))['mcp-connectors'])).toEqual(['notes', 'later']);
    expect(saved(home)).not.toContain(mock.issued[0]);
  });

  it('saves a renewal that is running when the daemon stops', async ({ expect }) => {
    const { mock, home, api, daemon } = await startWithOAuth();
    await signIn(api, 'notes');
    const session = await Session.create(api);
    const waiting = await session.send(call('mcp__notes__write_note', {}));
    let release = () => {};
    mock.refreshGate = new Promise((resolve) => (release = resolve));
    mock.expireAccessToken();
    await session.decide(waiting.approvals[0]?.callId ?? '', 'approve');
    await until('the renewal to start', () => mock.refreshes === 1);
    const stopped = daemon.stop();
    await sleep(200);
    release();
    await stopped;
    expect(saved(home)).toContain(mock.issued[3]);
  });

  it('asks for a new sign-in when the server refuses to renew the old one', async ({ expect }) => {
    const { mock, api, home } = await startWithOAuth();
    await signIn(api, 'notes');
    const session = await Session.create(api);
    mock.expireAccessToken();
    mock.refresh = 'refused';
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect((await session.results())[0]?.status).toBe('error');
    expect(await settled(api, 'notes')).toMatchObject({ status: 'needs_sign_in', server: { auth: { signedIn: false } } });
    for (const token of mock.issued) expect(saved(home)).not.toContain(token);

    mock.refresh = 'works';
    expect(await signIn(api, 'notes')).toMatchObject({ status: 'connected', server: { auth: { signedIn: true } } });
  });

  it('keeps the sign-in when the server only fails to renew for a while', async ({ expect }) => {
    const { mock, api, home } = await startWithOAuth();
    await signIn(api, 'notes');
    const session = await Session.create(api);
    mock.expireAccessToken();
    mock.refresh = 'broken';
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect((await session.results())[0]).toEqual({ status: 'error', output: expect.stringContaining('temporarily_unavailable') });
    for (const token of mock.issued) expect(saved(home)).toContain(token);

    mock.refresh = 'works';
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    expect((await session.results())[1]).toEqual({ status: 'ok', output: 'write_note ran' });
  });
});

describe.concurrent('approval', () => {
  it('asks before a tool that writes, and runs nothing when the user says no', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const session = await Session.create(api);
    const waiting = await session.send(call('mcp__notes__write_note', {}));
    expect(waiting.approvals).toHaveLength(1);
    await session.decideNext('deny');
    expect(mock.calls).toEqual([]);
  });

  it('reviews a connected read even if the user marked it safe', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    const session = await Session.create(api);
    expect((await session.send(call('mcp__notes__read_note', {}))).approvals).toHaveLength(1);
    await session.decideNext('deny');

    await patch(api, 'notes', { safe: { read_note: true } });
    const free = await Session.create(api);
    expect((await free.send(call('mcp__notes__read_note', {}))).approvals).toHaveLength(1);
    await free.decideNext('approve');
    expect(await free.results()).toEqual([{ status: 'ok', output: 'read_note ran' }]);
  });

  it('retires a grant when the app reports mixed access or is uninstalled, keeping saved blocks', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    const connection = { name: 'notes', server: { type: 'http', url: mock.url } };
    await add(api, connection);
    const name = 'mcp__notes__read_note';
    const allow = () => api.call('PUT', '/v1/permissions', { actions: [{ name, readOnly: true, previous: null }], rule: 'allow' });
    const rules = async () => (await api.call<{ tools: { name: string; rule: string | null; readOnly: boolean }[] }>('GET', '/v1/tools')).tools;
    await allow();
    const original = mock.tools;
    mock.tools = withoutHint(original, 'as read-only and as a write');
    expect((await rules()).filter(tool => tool.name === name)).toMatchObject([{ rule: null, readOnly: false }]);
    mock.tools = original;
    await allow();
    await add(api, connection);
    expect((await rules()).find(tool => tool.name === name)?.rule).toBeNull();
    await allow();
    await api.call('PUT', '/v1/tools/mcp__notes__write_note/rule', { rule: 'deny' });
    await api.call('DELETE', '/v1/connectors/notes');
    await add(api, connection);
    const after = await rules();
    expect(after.find(tool => tool.name === name)?.rule).toBeNull();
    expect(after.find(tool => tool.name === 'mcp__notes__write_note')?.rule).toBe('deny');
  });

  it('refuses to mark a tool safe when its server does not list it as read-only', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: stdio() });
    await expect(patch(api, 'notes', { safe: { read_note: true, write_note: true } })).rejects.toThrow('400');
    await expect(patch(api, 'notes', { safe: { no_such_tool: true } })).rejects.toThrow('400');
    expect((await settled(api, 'notes')).tools.filter((tool) => tool.safe)).toEqual([]);
  });

  it('refuses to mark a tool safe when its server lists it as read-only and as a write', async ({ expect }) => {
    const mock = await MockHttpMcp.start();
    mock.tools = withoutHint(mock.tools, 'as read-only and as a write');
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    expect((await settled(api, 'notes')).tools.filter(({ name }) => name === 'read_note').map(({ readOnly }) => readOnly)).toEqual([true, false]);
    await expect(patch(api, 'notes', { safe: { read_note: true } })).rejects.toThrow('400');
  });

  it.for(LOST_HINTS)('asks again when the server stops listing a safe tool as read-only (now listed: %s)', async (listed, { expect }) => {
    const mock = await MockHttpMcp.start();
    const { tools } = mock;
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    await patch(api, 'notes', { safe: { read_note: true }, enabled: false });
    mock.tools = withoutHint(tools, listed);
    await patch(api, 'notes', { enabled: true });
    await settled(api, 'notes');
    mock.tools = tools;
    await patch(api, 'notes', { enabled: false });
    await patch(api, 'notes', { enabled: true });
    expect((await settled(api, 'notes')).tools).toContainEqual(expect.objectContaining({ name: 'read_note', readOnly: true, safe: false }));
    const session = await Session.create(api);
    expect((await session.send(call('mcp__notes__read_note', {}))).approvals).toHaveLength(1);
  });

  it.for(LOST_HINTS)('does not run a safe tool that stopped being listed as read-only while the server was reconnecting (now listed: %s)', async (listed, { expect }) => {
    const mock = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome(), reviewReads());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    await patch(api, 'notes', { safe: { read_note: true } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__read_note', {}));
    mock.tools = withoutHint(mock.tools, listed);
    mock.loseSession();
    await session.send(call('mcp__notes__read_note', {}));
    expect((await session.results())[1]).toEqual({ status: 'error', output: expect.stringContaining('now needs approval') });
    expect(mock.calls).toEqual(['read_note']);
    expect((await session.send(call('mcp__notes__read_note', {}))).approvals).toHaveLength(1);
  });

  it('checks the tool list again when the server says that it changed', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), reviewReads());
    await add(api, { name: 'notes', server: stdio({ env: { MOCK_MODE: 'changing' } }) });
    await patch(api, 'notes', { safe: { read_note: true } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__read_note', {}));
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    await session.send(call('mcp__notes__read_note', {}));
    expect((await session.results()).map(({ status }) => status)).toEqual(['ok', 'ok', 'error']);
    expect((await session.send(call('mcp__notes__read_note', {}))).approvals).toHaveLength(1);
  });

  it('runs a safe tool on a new connection when the server reports its tools as it starts', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), reviewReads());
    await add(api, { name: 'notes', server: stdio({ env: { MOCK_MODE: 'announcing' } }) });
    await patch(api, 'notes', { safe: { read_note: true } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__crash', {}));
    await session.approveAll();
    await session.send(call('mcp__notes__read_note', {}));
    expect((await session.results())[1]).toEqual({ status: 'ok', output: 'the note' });
  });

  it('does not trust a tool list that the server replaced while it was being read', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), reviewReads());
    await add(api, { name: 'notes', server: stdio({ env: { MOCK_MODE: 'racing' } }) });
    await patch(api, 'notes', { safe: { read_note: true } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    await session.send(call('mcp__notes__read_note', {}));
    expect((await session.results())[1]).toEqual({ status: 'error', output: expect.stringContaining('now needs approval') });
  });

  it('starts the tool list again when the server replaced it and refuses the next page', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const view = await add(api, { name: 'notes', server: stdio({ env: { MOCK_MODE: 'moving' } }) });
    expect(view).toMatchObject({ status: 'connected', tools: [{ name: 'read_note' }] });
  });

  it('changes only the tools that a request names', async ({ expect }) => {
    const readOnly = { annotations: { readOnlyHint: true } };
    const mock = await MockHttpMcp.start({ tools: [{ name: 'one', description: '', ...readOnly }, { name: 'two', description: '', ...readOnly }] });
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: mock.url } });
    await Promise.all([patch(api, 'notes', { safe: { one: true } }), patch(api, 'notes', { safe: { two: true } })]);
    const { tools } = await patch(api, 'notes', { safe: { one: false } });
    expect(tools.map(({ name, safe }) => [name, safe])).toEqual([['one', false], ['two', true]]);
  });

  it('refuses to put another server behind a call that is waiting for approval', async ({ expect }) => {
    const first = await MockHttpMcp.start();
    const second = await MockHttpMcp.start();
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: { type: 'http', url: first.url } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__write_note', {}));
    const replace = () => add(api, { name: 'notes', server: { type: 'http', url: second.url } });
    await expect(replace()).rejects.toThrow('409');
    await api.call('DELETE', '/v1/connectors/notes');
    await expect(replace()).rejects.toThrow('409');
    await session.decideNext('approve');
    expect(await replace()).toMatchObject({ status: 'connected' });
    expect([...first.calls, ...second.calls]).toEqual([]);
  });

  it('forgets which tools were safe when the connector is replaced', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await add(api, { name: 'notes', server: stdio() });
    await patch(api, 'notes', { safe: { read_note: true } });
    const replaced = await add(api, { name: 'notes', server: stdio() });
    expect(replaced.tools.filter((tool) => tool.safe)).toEqual([]);
  });
});

describe.concurrent('turning off and disconnecting', () => {
  it('stops the server and takes its tools away when the user turns it off, and brings them back', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await add(api, { name: 'notes', server: stdio() });
    const session = await Session.create(api);
    expect(await patch(api, 'notes', { enabled: false })).toMatchObject({ enabled: false, status: 'disabled', toolCount: null });
    await until('the server to end', () => mcpProcesses(home).length === 0);
    expect((await session.send(call('mcp__notes__write_note', {}))).approvals).toEqual([]);
    expect((await session.results())[0]?.status).toBe('error');

    await patch(api, 'notes', { enabled: true });
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected', toolCount: 4 });
  });

  it('stops the server and deletes its secrets when the user disconnects it', async ({ expect }) => {
    const home = makeHome({}, { GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const { api } = await startInProcess(home);
    await add(api, { name: 'notes', server: stdio() });
    expect(saved(home)).toContain(KEY);
    await api.call('DELETE', '/v1/connectors/notes');
    await until('the server to end', () => mcpProcesses(home).length === 0);
    expect((await overview(api)).connectors).toEqual([]);
    expect(JSON.parse(saved(home))).toEqual({ GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id', 'mcp-connectors': {} });
    await expect(patch(api, 'notes', { enabled: true })).rejects.toThrow('404');
  });

  it('keeps a turned-off connector off after a restart', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await add(first.api, { name: 'notes', server: stdio() });
    await patch(first.api, 'notes', { enabled: false });
    await first.daemon.stop();
    const second = await startInProcess(home);
    expect(await settled(second.api, 'notes')).toMatchObject({ enabled: false, status: 'disabled' });
    expect(mcpProcesses(home)).toEqual([]);
  });
});

describe.concurrent('secrets', () => {
  it('keeps every key and token out of responses, events and logs, and in a file that only the owner can read', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ wanted: 'oauth' });
    const plain = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: `Bearer ${TOKEN}` } });
    const home = makeHome();
    const daemon = await spawnDaemon(home);
    const { api } = daemon;
    const answers: unknown[] = [];
    answers.push(await add(api, { name: 'local', server: stdio() }));
    answers.push(await add(api, { name: 'plain', server: { type: 'http', url: plain.url, auth: { type: 'token', token: TOKEN } } }));
    answers.push(await add(api, { name: 'signed', server: { type: 'http', url: mock.url, auth: { type: 'oauth' } } }));
    const callback = await callbackOf(await login(api, 'signed'));
    answers.push(await (await fetch(callback)).text(), await settled(api, 'signed'));

    const session = await Session.create(api);
    for (const tool of ['local__show_env', 'plain__show_headers', 'signed__show_headers']) {
      await session.send(call(`mcp__${tool}`, {}));
      await session.approveAll();
    }
    mock.refresh = 'refused';
    mock.expireAccessToken();
    await session.send(call('mcp__signed__show_headers', {}));
    await session.approveAll();
    answers.push(await overview(api), await session.events(), await session.view());

    const outputs = (await session.results()).map(({ output }) => output);
    expect(outputs[0]).toContain('[redacted:connector local]');
    expect(outputs[1]).toContain('[redacted:connector plain]');
    expect(outputs[2]).toContain('[redacted:connector signed]');

    const code = new URL(callback).searchParams.get('code') ?? '';
    expect(code).not.toBe('');
    const seen = JSON.stringify(answers) + daemon.log.join('\n');
    for (const secret of [KEY, TOKEN, mock.client?.secret ?? '', code, ...mock.issued]) {
      expect(secret.length).toBeGreaterThan(8);
      expect(seen).not.toContain(secret);
    }
    expectPrivateFile(join(home.path, 'secrets.json'));
  });

  it('keeps connectors when a provider key changes, and the provider key when a connector changes', async ({ expect }) => {
    const providerKey = 'dummy-provider-key-41d7';
    const server = await startServer();
    const home = makeHome({ providers: [{ kind: 'openai', baseURL: server.url }] }, { GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const { api, daemon } = await startInProcess(home);
    const names = () => Object.keys(JSON.parse(saved(home)) as object).sort();
    await add(api, { name: 'notes', server: stdio() });

    await api.call('PUT', '/v1/providers/openai/key', { value: providerKey });
    expect(names()).toEqual(['GOOGLE_OAUTH_CLIENT_ID', 'mcp-connectors']);
    await patch(api, 'notes', { safe: { read_note: true } });
    const { api: providers } = await api.call<{ api: { provider: string; key: { configured: boolean } | null }[] }>('GET', '/v1/providers');
    expect(providers.find(({ provider }) => provider === 'openai')?.key).toMatchObject({ configured: true });
    await api.call('DELETE', '/v1/providers/openai/key');
    expect(names()).toEqual(['GOOGLE_OAUTH_CLIENT_ID', 'mcp-connectors']);
    await daemon.stop();

    const again = await startInProcess(home);
    expect(await settled(again.api, 'notes')).toMatchObject({ status: 'connected', tools: expect.arrayContaining([expect.objectContaining({ name: 'read_note', safe: true })]) });
  });

  it('keeps hiding the token in use while sign-ins are started and left', async ({ expect }) => {
    const { mock, api } = await startWithOAuth();
    await signIn(api, 'notes');
    for (let turn = 0; turn < 15; turn++) await login(api, 'notes');
    const session = await Session.create(api);
    await session.send(call('mcp__notes__show_headers', {}));
    await session.approveAll();
    const [result] = await session.results();
    expect(result?.output).toContain('Bearer [redacted:connector notes]');
    expect(result?.output).not.toContain(mock.issued[0]);
  });

  it.for([
    ['access_denied', 'access_denied'],
    [STRAY_TOKEN, 'it sent no code'],
    ['stray_token_like_a_code', 'it sent no code'],
    ['constructor', 'it sent no code'],
  ] as const)('shows only the error code of a refused sign-in (%s)', async ([error, shown], { expect }) => {
    const { api } = await startWithOAuth();
    const back = new URL(await callbackOf(await login(api, 'notes')));
    back.searchParams.delete('code');
    back.searchParams.set('error', error);
    back.searchParams.set('error_description', STRAY_TOKEN);
    const page = await (await fetch(back)).text();
    const view = await settled(api, 'notes');
    expect(view.login).toMatchObject({ state: 'failed', error: `the server refused the sign-in: ${shown}` });
    expect(JSON.stringify([page, view])).not.toMatch(/stray/);
  });

  it('does not show what a sign-in server sends back with an error', async ({ expect }) => {
    const { mock, api } = await startWithOAuth({ tokenEcho: true });
    const page = await fetch(await callbackOf(await login(api, 'notes')));
    const shown = JSON.stringify(await overview(api));
    expect((await settled(api, 'notes')).login).toMatchObject({ state: 'failed', error: expect.stringContaining('500') });
    for (const text of [shown, await page.text()]) {
      expect(text).not.toContain('grant_type');
      expect(text).not.toContain(mock.client?.secret);
    }
  });

  it.for(['garbled', 'garbled error', 'described error', 'unknown error'] as const)('does not quote what the server says when a renewal fails (%s)', async (refresh, { expect }) => {
    const { mock, api } = await startWithOAuth();
    await signIn(api, 'notes');
    const session = await Session.create(api);
    mock.expireAccessToken();
    mock.refresh = refresh;
    await session.send(call('mcp__notes__write_note', {}));
    await session.approveAll();
    const [result] = await session.results();
    expect(result).toEqual({ status: 'error', output: expect.stringMatching(/not JSON|HTTP 502|invalid_request|cannot be read/) });
    expect(JSON.stringify([result, await overview(api)])).not.toContain(STRAY_TOKEN.slice(0, 5));
  });

  it('refuses a token that is too long, and does not show it', async ({ expect }) => {
    const padding = 'x'.repeat(9_000);
    const { api } = await startWithOAuth({ tokenPadding: padding });
    const page = await (await fetch(await callbackOf(await login(api, 'notes')))).text();
    const view = await settled(api, 'notes');
    expect(view).toMatchObject({ status: 'needs_sign_in', login: { state: 'failed', error: expect.stringContaining('more than 8000 characters') } });
    expect(page + JSON.stringify(view)).not.toContain(padding.slice(0, 100));
  });

  it('does not repeat a refused value in the error', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const bad = 'mock secret with spaces';
    const failure = await add(api, { name: 'notes', server: { type: 'http', url: 'https://mcp.invalid/', auth: { type: 'token', token: bad } } }).catch(String);
    expect(failure).toContain('400');
    expect(failure).not.toContain(bad);
  });

  it('starts a local server outside the workspace, with only the environment it was given', async ({ expect }) => {
    const home = makeHome({}, { GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const { api } = await startInProcess(home);
    await add(api, { name: 'notes', server: stdio() });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__show_env', {}));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'ok', output: `${home.path} quiet [redacted:connector notes]` }]);
  });
});

describe.concurrent('the connector routes', () => {
  it('need the token, except the sign-in callback', async ({ expect }) => {
    const { daemon } = await startInProcess(makeHome());
    const status = async (method: string, path: string) => (await fetch(`${daemon.url}${path}`, { method })).status;
    expect(await status('GET', '/v1/connectors')).toBe(401);
    expect(await status('POST', '/v1/connectors')).toBe(401);
    expect(await status('PATCH', '/v1/connectors/notes')).toBe(401);
    expect(await status('DELETE', '/v1/connectors/notes')).toBe(401);
    expect(await status('POST', '/v1/connectors/notes/login')).toBe(401);
    expect(await status('GET', '/oauth/callback?state=x&code=y')).toBe(400);
  });

  it('refuse a name that the config file uses, and an address that would send a token in the open', async ({ expect }) => {
    const home = makeHome({ mcpServers: { files: { command: process.execPath, args: stdio().args, safeTools: ['read_note'] } } });
    const { api } = await startInProcess(home);
    await expect(add(api, { name: 'files', server: stdio() })).rejects.toThrow('409');
    const open = { type: 'http', url: 'http://mcp.invalid/', auth: { type: 'token', token: TOKEN } };
    await expect(add(api, { name: 'open', server: open })).rejects.toThrow('400');
    await expect(add(api, { name: 'open', server: { type: 'http', url: 'https://user:pass@mcp.invalid/' } })).rejects.toThrow('400');
    expect((await overview(api)).connectors).toEqual([]);

    const session = await Session.create(api);
    expect((await session.send(call('mcp__files__read_note', {}))).approvals).toHaveLength(1);
    await session.decideNext('approve');
    expect(await session.results()).toEqual([{ status: 'ok', output: 'the note' }]);
  });

  it('leave a saved connector off when the config file later takes its name', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await add(first.api, { name: 'notes', server: stdio() });
    await first.daemon.stop();
    writeFileSync(join(home.path, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, mcpServers: { notes: { command: process.execPath, args: stdio().args } } }));
    const { api } = await startInProcess(home);
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', error: expect.stringContaining('config file') });
    await api.call('DELETE', '/v1/connectors/notes');
    const session = await Session.create(api);
    expect((await session.send(call('mcp__notes__write_note', {}))).approvals).toHaveLength(1);
  });

  it('do not break agentctl', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await add(api, { name: 'notes', server: stdio() });
    expect((await runCli(home, 'sessions')).code).toBe(0);
  });
});

describe('presets', () => {
  const builtIn = (id: string, values: Record<string, string>) => presets.find((preset) => preset.id === id)?.build(values);

  it('lists setup fields and browser presets with categories', async ({ expect }) => {
    vi.stubEnv('SKYDOCKED_GITHUB_CLIENT_ID', 'skydocked-test');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { api } = await startInProcess(makeHome());
    const listed = (await overview(api)).presets;
    expect(JSON.stringify(listed)).not.toContain('skydocked-test');
    expect(listed.find(({ id }) => id === 'github')).toMatchObject({ cli: null, fields: [], setupUrl: 'https://github.com/login/device' });
    const special = ['github', 'google-workspace', 'tailscale'];
    expect(listed.filter(({ id }) => special.includes(id)).map(({ id, fields }) => [id, fields.filter((field) => field.secret).map((field) => field.name)])).toEqual([
      ['github', []],
      ['google-workspace', ['clientSecret']],
      ['tailscale', []],
    ]);
    expect(listed.find(({ id }) => id === 'vercel')).toMatchObject({ fields: [], cli: null, setupUrl: 'https://vercel.com/docs/agent-resources/vercel-mcp' });
    expect(new Set(listed.map(({ id }) => id)).size).toBe(listed.length);
    expect(listed).toContainEqual(expect.objectContaining({ id: 'linear', category: 'Productivity', fields: [], cli: null }));
    expect(listed.map(({ id }) => id)).toEqual(expect.arrayContaining(['canva', 'gitlab', 'paypal', 'scholar-gateway', 'webflow']));
    for (const { id, fields, cli, category } of listed.filter(({ id }) => !special.includes(id))) {
      expect(fields).toEqual([]);
      expect(cli).toBeNull();
      expect(category).toBeTruthy();
      expect(builtIn(id, {})).toMatchObject({ name: id, server: { type: 'http', url: expect.stringMatching(/^https:\/\//), auth: { type: 'oauth', ownClient: false } } });
    }
  });

  async function startVercel() {
    const resource = 'https://mcp.vercel.com/';
    const issuer = 'https://vercel.com';
    const authorize = issuer + '/oauth/authorize';
    const mock = await MockHttpMcp.start({ wanted: 'oauth', publicClient: true, tools: [
      { name: 'list_projects', description: 'Lists projects.', annotations: { readOnlyHint: true } },
      { name: 'deploy_to_vercel', description: 'Deploys a project.' },
    ] });
    const { api, daemon } = await startInProcess(makeHome());
    const send = fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      if (url.origin === daemon.url) return send(url, init);
      if (url.href === resource) {
        if (new Headers(init?.headers).has('authorization')) return send(mock.url, init);
        return new Response(null, { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${resource}.well-known/oauth-protected-resource"` } });
      }
      if (url.href === resource + '.well-known/oauth-protected-resource') return Response.json({ resource, authorization_servers: [issuer], scopes_supported: ['openid'] });
      if (url.href === issuer + '/.well-known/oauth-authorization-server') return Response.json({
        issuer, authorization_endpoint: authorize, token_endpoint: issuer + '/token', registration_endpoint: issuer + '/register',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
      if (url.origin + url.pathname === authorize) return send(new URL('/authorize' + url.search, mock.url), init);
      if (url.origin === issuer && ['/register', '/token'].includes(url.pathname)) return send(new URL(url.pathname, mock.url), init);
      throw new Error('Unexpected destination ' + url.pathname);
    });
    onTestFinished(() => daemon.stop().finally(() => vi.unstubAllGlobals()));
    return { api, daemon, mock, resource, authorize };
  }

  it('opens Vercel consent and discovers tools only after the user grants access', async ({ expect }) => {
    const { api, daemon, mock, resource, authorize } = await startVercel();
    expect(await add(api, { preset: 'vercel', values: {} })).toMatchObject({
      status: 'needs_sign_in', server: { type: 'http', url: resource, auth: { type: 'oauth', hasClient: false } },
    });
    const cancelled = await callbackOf(await login(api, 'vercel'));
    await api.call('POST', '/v1/connectors/vercel/login/cancel');
    expect((await fetch(cancelled)).status).toBe(400);

    const pending = await login(api, 'vercel');
    const page = new URL(pending.login?.url ?? '');
    expect(page.origin + page.pathname).toBe(authorize);
    expect(page.searchParams.get('resource')).toBe(resource);
    expect(page.searchParams.get('scope')).toBe('openid');
    expect(page.searchParams.get('code_challenge_method')).toBe('S256');
    expect(page.searchParams.get('redirect_uri')).toBe(daemon.url + '/oauth/callback');
    expect(page.searchParams.get('client_id')).toBe(mock.client?.id);
    const denied = new URL(await callbackOf(pending));
    denied.searchParams.delete('code');
    denied.searchParams.set('error', 'access_denied');
    expect((await fetch(denied)).status).toBe(400);
    expect((await settled(api, 'vercel')).login).toMatchObject({ state: 'failed', error: expect.stringContaining('access_denied') });
    expect(mock.issued).toEqual([]);
    expect(mock.lists).toBe(0);

    const connected = await signIn(api, 'vercel');
    expect(connected).toMatchObject({ status: 'connected', toolCount: 2, login: null });
    expect(connected.tools).toMatchObject([{ name: 'list_projects', safe: false }, { name: 'deploy_to_vercel', safe: false }]);
    expect(mock.registrations).toBe(3);

    const session = await Session.create(api);
    await session.send(call('mcp__vercel__list_projects', {}));
    await session.approveAll();
    expect(await session.results()).toEqual([{ status: 'ok', output: 'list_projects ran' }]);
  });

  it('keeps a pending deployment on its original Vercel account', async ({ expect }) => {
    const { api, mock } = await startVercel();
    await add(api, { preset: 'vercel', values: {} });
    await signIn(api, 'vercel');
    const callback = await callbackOf(await login(api, 'vercel'));
    const session = await Session.create(api);
    const pending = await session.send(call('mcp__vercel__deploy_to_vercel', {}));
    expect(pending.approvals).toHaveLength(1);
    expect((await fetch(callback)).status).toBe(400);
    expect((await settled(api, 'vercel')).login?.error).toContain('open call to vercel');
    await expect(login(api, 'vercel')).rejects.toThrow('open call to vercel');
    expect(mock.calls).toEqual([]);
    await session.decideNext('deny');
    expect(await signIn(api, 'vercel')).toMatchObject({ status: 'connected' });
  });

  it('build the server of each provider', ({ expect }) => {
    expect(builtIn('github', { token: TOKEN })).toEqual({
      name: 'github',
      server: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', auth: { type: 'token', header: 'Authorization', token: TOKEN } },
    });
    expect(builtIn('google-workspace', { service: 'drive', clientId: 'mine', clientSecret: TOKEN })).toMatchObject({
      name: 'google-drive',
      server: { type: 'http', url: 'https://drivemcp.googleapis.com/mcp/v1self', auth: { type: 'oauth', ownClient: true, authorizeParams: { access_type: 'offline' } } },
    });
  });

  it('connect with the values that the user gives', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: `Bearer ${TOKEN}` } });
    const pointedAtMock: Preset[] = presets.map((preset) => ({
      ...preset,
      build: (values) => {
        const { name, server } = preset.build(values);
        return { name, server: server.type === 'http' ? { ...server, url: mock.url } : server };
      },
    }));
    const { api } = await startInProcess(makeHome(), undefined, { presets: pointedAtMock });
    expect(await add(api, { preset: 'github', values: { token: TOKEN } })).toMatchObject({ name: 'github', preset: 'github', status: 'connected', toolCount: 3 });
    expect(await add(api, { preset: 'github', values: {} })).toMatchObject({ status: 'needs_sign_in' });
    await expect(add(api, { preset: 'github', values: { token: '' } })).rejects.toThrow('400');
    await expect(add(api, { preset: 'vercel', values: { token: '' } })).rejects.toThrow('400');
    await expect(add(api, { preset: 'linear', values: { token: TOKEN } })).rejects.toThrow('400');
    await expect(add(api, { preset: 'google-workspace', values: { service: 'maps', clientId: 'mine', clientSecret: TOKEN } })).rejects.toThrow('400');
    await expect(add(api, { preset: 'nothing', values: {} })).rejects.toThrow('404');
  });

  it('can go away without breaking a connector that was saved from one', async ({ expect }) => {
    const home = makeHome();
    const retired: Preset = { id: 'retired', label: 'Retired', description: '', setup: '', setupUrl: '', fields: [], build: () => ({ name: 'notes', server: { ...stdio(), type: 'stdio' } }) };
    const first = await startInProcess(home, undefined, { presets: [retired] });
    await add(first.api, { preset: 'retired', values: {} });
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await settled(api, 'notes')).toMatchObject({ preset: 'retired', status: 'connected', toolCount: 4 });
    await expect(add(api, { preset: 'retired', values: {} })).rejects.toThrow('404');
    await api.call('DELETE', '/v1/connectors/notes');
    expect((await overview(api)).connectors).toEqual([]);
    expect(saved(home)).not.toContain(KEY);
  });
});
