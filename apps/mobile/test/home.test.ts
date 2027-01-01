import { createServer } from 'node:http';
import { expect, test, vi } from 'vitest';
import { createConnection, type Connection } from '../src/state/connection';
import { draftOf, saveDraft } from '../src/routines/edit';
import { eventStream, fakeFetch, frame, json, memoryVault, randomBytes } from './helpers';

const server = 'https://home.example.com';
const account = { id: 'one', email: 'one@example.com' };
const session = { account, token: 'phone-session' };
const draft = { turnId: 't1', text: 'private draft', problem: 'offline' };

function connected(connection: Connection) {
  const { current } = connection.store.get();
  if (current.status !== 'connected') throw new Error('not connected');
  return current.client;
}

test('signs in once and uses the saved device session for desktop bots, chat, memory, routines and work', async () => {
  const vault = memoryVault();
  const bot = { id: 'b1', name: 'Planner', sessionId: 's1' };
  const event = { seq: 1, at: '2026-12-15T17:30:00Z', kind: 'session_created', title: 'Plan' };
  const { fetch, sent } = fakeFetch(({ url, body }) => {
    switch (new URL(url).pathname) {
      case '/v1/home/login': return json({ ...session, password: 'discard' });
      case '/v1/home/account': return json({ account });
      case '/v1/agents': return json({ agents: [bot] });
      case '/v1/sessions': return json({ sessions: [{ id: 's1', title: 'Plan', origin: { kind: 'chat' }, status: 'running', lastSeq: 1 }] });
      case '/v1/sessions/s1/stream': return eventStream([frame(event)]);
      case '/v1/sessions/s1/messages': return json({ result: 'started' });
      case '/v1/memories': return json({ memories: [{ id: 1, text: 'Plan on Fridays', createdAt: event.at }] });
      case '/v1/routines': return json({ ...Object(body), id: 'r1', paused: false, nextRunAt: null });
      case '/v1/library': return json({ truncated: false, files: [{ path: 'plan.md', type: 'text/markdown', size: 2, modifiedAt: event.at }] });
      case '/v1/home/session': return json({ ok: true });
      default: throw new Error(url);
    }
  });
  const first = createConnection({ vault, fetch, randomBytes });
  await first.signIn(' https://HOME.example.com/ ', ' one@example.com ', ' pass word ');
  expect(sent[0]).toEqual({ url: server + '/v1/home/login', method: 'POST', headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: { email: account.email, password: ' pass word ' } });
  expect(JSON.stringify(vault.saved)).not.toContain('password');
  expect(JSON.stringify(vault.saved)).not.toContain('pass word');

  const next = createConnection({ vault, fetch, randomBytes });
  await next.restore();
  const client = connected(next);
  expect(client.account).toEqual(account);
  expect(await client.agents()).toEqual([bot]);
  expect(await client.sessions()).toMatchObject([{ id: bot.sessionId, status: 'running' }]);
  const stream = client.stream(bot.sessionId, 0, new AbortController().signal);
  expect((await stream.next()).value).toEqual([event]);
  await stream.return(undefined);
  await client.post(bot.sessionId, { text: 'Hello', turnId: 'one' });
  expect(await client.memories()).toMatchObject([{ text: 'Plan on Fridays' }]);
  const routine = await saveDraft(client, { ...draftOf(null), botId: bot.id, title: 'Plan', prompt: 'Make a plan' }, null);
  expect(routine.botId).toBe(bot.id);
  expect((await client.library()).files).toMatchObject([{ path: 'plan.md' }]);
  expect(await next.forget()).toBe(true);
  expect(sent.at(-1)).toMatchObject({ url: server + '/v1/home/session', method: 'DELETE' });
  for (const request of sent.slice(1)) {
    expect(request.url.startsWith(server + '/v1/')).toBe(true);
    expect(request.headers.authorization).toBe('Bearer phone-session');
  }
  expect(vault.saved).toEqual({});
  expect(next.store.get().current.status).toBe('none');
});

test.each([
  'http://100.101.102.103:7718', 'http://my.tailnet.ts.net', 'http://localhost:7718', 'http://127.1:1234',
  'http://127.0.0.1:8000@example.com', 'https://user@example.com', 'https://example.com/..', 'https://example.com/path',
  'https://example.com?', 'https://example.com#', 'https://example.com\\other', 'example.com',
])('never sends a password to %s', async (address) => {
  const { fetch, sent } = fakeFetch(() => json(session));
  const connection = createConnection({ vault: memoryVault(), fetch, randomBytes });
  await expect(connection.signIn(address, account.email, 'pw')).rejects.toMatchObject({ problem: 'rejected' });
  expect(sent).toEqual([]);
});

test('allows literal loopback for tests and never follows a redirect with the password', async () => {
  const paths: (string | undefined)[] = [];
  const local = createServer((req, res) => {
    paths.push(req.url);
    if (paths.length === 1) res.writeHead(307, { location: '/elsewhere' }).end();
    else res.end(JSON.stringify(req.method === 'POST' ? session : { ok: true }));
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  try {
    const address = local.address();
    if (!address || typeof address === 'string') throw new Error('No loopback port');
    const url = `http://127.0.0.1:${address.port}`;
    const connection = createConnection({ vault: memoryVault(), fetch, randomBytes });
    await expect(connection.signIn(url, account.email, 'pw')).rejects.toMatchObject({ problem: 'unreachable' });
    await connection.signIn(url, account.email, 'pw');
    expect(await connection.forget()).toBe(true);
    expect(paths).toEqual(['/v1/home/login', '/v1/home/login', '/v1/home/session']);
  } finally {
    local.close();
  }
});

test.each([401, 500, 200])('an unsuccessful login or malformed response (%s) leaves the phone signed out', async (status) => {
  const vault = memoryVault();
  const { fetch } = fakeFetch(() => json({ error: 'bad credentials', token: 'partial' }, status));
  const connection = createConnection({ vault, fetch, randomBytes });
  await connection.restore();
  await expect(connection.signIn(server, account.email, 'pw')).rejects.toMatchObject({ problem: status === 401 ? 'refused' : status === 200 ? 'malformed' : 'rejected' });
  expect(connection.store.get().current.status).toBe('none');
  expect(vault.saved).toEqual({});
});

test('a keychain failure revokes the unused device session', async () => {
  const vault = memoryVault();
  vault.write = async () => { throw new Error('locked'); };
  const { fetch, sent } = fakeFetch(({ method }) => json(method === 'POST' ? session : { ok: true }));
  const connection = createConnection({ vault, fetch, randomBytes });
  await expect(connection.signIn(server, account.email, 'pw')).rejects.toMatchObject({ problem: 'rejected' });
  expect(sent.at(-1)).toMatchObject({ method: 'DELETE', headers: { authorization: 'Bearer phone-session' } });
  expect(vault.saved).toEqual({});
});

test('drafts and model choices survive restarts and stay separate across accounts, servers and relay', async () => {
  const vault = memoryVault({ 'skydocked.unsent': JSON.stringify({ s1: draft }), 'skydocked.choice': JSON.stringify({ provider: 'relay' }) });
  let identity = session;
  const { fetch } = fakeFetch(({ method }) => json(method === 'DELETE' ? { ok: true } : identity));
  const first = createConnection({ vault, fetch, randomBytes });
  await first.signIn(server, account.email, 'pw');
  expect(first.unsent.store.get().byChat).toEqual({});
  expect(first.selection).toBeNull();
  first.unsent.keep('s1', draft);
  first.rememberChoice({ provider: 'one', model: 'test' });
  const restored = createConnection({ vault, fetch, randomBytes });
  await restored.restore();
  expect(restored.unsent.store.get().byChat).toEqual({ s1: draft });
  expect(restored.selection).toEqual({ provider: 'one', model: 'test' });
  const previous = restored.unsent;
  const beforeLogout = { ...vault.saved };
  await restored.forget();
  identity = { account: { id: 'two', email: 'two@example.com' }, token: 'second-token' };
  await restored.signIn(server, identity.account.email, 'pw');
  previous.keep('s1', draft);
  expect(restored.unsent.store.get().byChat).toEqual({});
  expect(restored.selection).toBeNull();
  expect(JSON.stringify(vault.saved)).not.toContain(session.token);
  expect(connected(restored).account).toEqual(identity.account);

  for (const host of [server, 'https://another.example.com']) {
    const stale = memoryVault({ ...beforeLogout });
    delete stale.saved['skydocked.connection'];
    const clean = createConnection({ vault: stale, fetch, randomBytes });
    if (host !== server) identity = session;
    await clean.signIn(host, identity.account.email, 'pw');
    expect(clean.unsent.store.get().byChat).toEqual({});
    expect(clean.selection).toBeNull();
  }
});

test.each([401, 503])('clears the local session even when revocation returns %s', async (status) => {
  const vault = memoryVault();
  const resetDevice = vi.fn(async () => {});
  const { fetch, sent } = fakeFetch(({ method }) => method === 'POST' ? json(session) : json({ error: 'unavailable' }, status));
  const connection = createConnection({ vault, fetch, randomBytes, resetDevice });
  await connection.signIn(server, account.email, 'pw');
  connection.unsent.keep('s1', draft);
  connection.rememberChoice({ provider: 'one', model: 'test' });
  const prior = connected(connection);
  resetDevice.mockClear();
  expect(await connection.forget()).toBe(status === 401);
  await expect(prior.sessions()).rejects.toThrow();
  expect(sent.map((request) => request.method)).toEqual(['POST', 'DELETE']);
  expect(resetDevice).toHaveBeenCalledOnce();
  expect(vault.saved).toEqual({});
  expect(connection.store.get().current.status).toBe('none');
});

test.each([401, 200])('does not open cached chats when a saved session is revoked or belongs to another account (%s)', async (status) => {
  const vault = memoryVault();
  const { fetch, sent } = fakeFetch(({ method }) => method === 'POST' ? json(session) : json({ account: { ...account, id: 'different' } }, status));
  const first = createConnection({ vault, fetch, randomBytes });
  await first.signIn(server, account.email, 'pw');
  first.unsent.keep('s1', draft);
  const next = createConnection({ vault, fetch, randomBytes });
  await next.restore();
  expect(sent.at(-1)).toMatchObject({ url: server + '/v1/home/account', headers: { authorization: 'Bearer phone-session' } });
  expect(next.store.get().current.status).toBe('none');
  expect(next.unsent.store.get().byChat).toEqual({});
  expect(JSON.stringify(vault.saved)).not.toContain(session.token);
});

test('a Home outage marks cached runs offline until the box answers again', async () => {
  let down = true;
  const { fetch } = fakeFetch(({ method }) => {
    if (method === 'POST') return json(session);
    return down ? json({ error: 'home_starting' }, 503) : json({ runs: [] });
  });
  const connection = createConnection({ vault: memoryVault(), fetch, randomBytes });
  await connection.signIn(server, account.email, 'pw');
  const client = connected(connection);
  await expect(client.runs('brief')).rejects.toMatchObject({ status: 503 });
  expect(connection.store.get().reach).toMatchObject({ status: 'offline', cause: 'home' });
  down = false;
  expect(await client.runs('brief')).toEqual([]);
  expect(connection.store.get().reach.status).toBe('online');
});

test('an offline restart keeps the saved session and drafts', async () => {
  const vault = memoryVault();
  const { fetch } = fakeFetch(({ method }) => method === 'POST' ? json(session) : json({ error: 'down' }, 503));
  const first = createConnection({ vault, fetch, randomBytes });
  await first.signIn(server, account.email, 'pw');
  first.unsent.keep('s1', draft);
  const next = createConnection({ vault, fetch, randomBytes });
  await next.restore();
  expect(connected(next).account).toEqual(account);
  expect(next.unsent.store.get().byChat).toEqual({ s1: draft });
});

test('a second sign-in cannot overwrite a login in progress', async () => {
  const { fetch, sent } = fakeFetch(() => json(session));
  const connection = createConnection({ vault: memoryVault(), fetch, randomBytes });
  const first = connection.signIn(server, account.email, 'pw');
  await expect(connection.signIn(server, 'two@example.com', 'pw')).rejects.toMatchObject({ problem: 'rejected' });
  await first;
  expect(sent).toHaveLength(1);
  expect(connected(connection).account).toEqual(account);
});
