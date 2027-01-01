import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { it, vi } from 'vitest';
import { installStubs } from './stubs.js';
import { initHome, loadAccount } from '../src/home/account.js';
import { HOSTED } from '../src/hosted-providers.js';
import { forwardHome, startHomeGateway } from '../src/home/gateway.js';
import { listen } from '../src/http.js';
import { call as toolCall, expectPrivateFile, makeHome, onFileFinished, Session, startInProcess, until, type Home } from './helpers.js';

const email = 'owner@example.net';
const password = 'a test password for home';
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const call = (url: string, token: string, path: string, method = 'GET') => fetch(url + path, { headers: auth(token), method, signal: AbortSignal.timeout(5000) });
const login = (url: string, credentials: unknown = { email, password }) =>
  fetch(url + '/v1/home/login', { method: 'POST', body: JSON.stringify(credentials) });

async function signIn(url: string) {
  const response = await login(url);
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  return (await response.json()) as { account: { id: string; email: string }; token: string };
}

async function start(home: Home, daemon: { url: string; token: string }) {
  const gateway = await startHomeGateway(loadAccount(home.path), daemon);
  if (!gateway) throw new Error('gateway disabled');
  onFileFinished(async () => gateway.close());
  return gateway;
}

it.for(process.platform === 'linux' ? ['local', 'managed'] : ['local'])('allows API accounts but no local model or CLI setup through the gateway (%s)', async (mode, { expect }) => {
  // A managed box runs only on Linux, because its commands use a Unix socket. The gateway rules are the same everywhere.
  if (mode === 'local') vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', '1');
  const { api } = await startInProcess(makeHome(), undefined, mode === 'managed' ? { managedAccountId: randomUUID() } : {}).finally(() => vi.unstubAllEnvs());
  const server = createServer((incoming, outgoing) => {
    void forwardHome(api, incoming, outgoing, { managed: true, cli: false }).catch(() => outgoing.destroy());
  });
  const url = await listen(server, 0);
  onFileFinished(async () => { server.closeAllConnections(); server.close(); });
  const add = (provider: string) => fetch(`${url}/v1/providers/${provider}/accounts`, {
    method: 'POST', body: JSON.stringify({ action: 'add', label: 'Work', value: 'sample-work-api-key' }),
  });
  expect(await (await fetch(url + '/v1/providers')).json()).not.toHaveProperty('privateHomeCli');
  // Skydocked Cloud asks this before it restarts a Home to update it.
  expect(await (await fetch(url + '/v1/working')).json()).toEqual({ working: false });
  expect((await fetch(url + '/v1/working', { method: 'POST' })).status).toBe(404);
  // A managed workspace grant cannot stand in for sync enrollment.
  for (const path of ['/v1/home/sync', '/v1/home/sync/history']) {
    expect((await fetch(url + path)).status).toBe(404);
    expect((await fetch(url + path, { method: 'PUT', body: '{}' })).status).toBe(404);
  }
  expect((await add('codex-cli')).status).toBe(404);
  expect((await add('ollama')).status).toBe(404);
  const response = await add('openai');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: expect.any(String), login: null });
});

it.runIf(process.platform === 'linux')('offers CLI accounts on a managed Home only when its operator turned them on', async ({ expect }) => {
  const home = makeHome();
  const stubs = installStubs(home, { claude: { signedIn: false } });
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', '1');
  const { api } = await startInProcess(home, undefined, { managedAccountId: randomUUID(), cliFolders: [stubs.directory] }).finally(() => vi.unstubAllEnvs());
  const serve = async (privateHomeCli: boolean) => {
    const server = createServer((incoming, outgoing) => {
      void forwardHome(api, incoming, outgoing, { managed: true, cli: privateHomeCli }).catch(() => outgoing.destroy());
    });
    onFileFinished(async () => { server.closeAllConnections(); server.close(); });
    return listen(server, 0);
  };
  const post = (url: string, path: string, body: unknown) => fetch(`${url}/v1/providers/${path}`, { method: 'POST', body: JSON.stringify(body) });
  const on = await serve(true);
  const overview = await (await fetch(on + '/v1/providers')).json() as object;
  expect(overview).toMatchObject({ privateHomeCli: true, agents: [], cli: expect.arrayContaining([expect.objectContaining({ provider: 'claude-cli', methods: ['browser'], install: null })]) });

  const add = { action: 'add', label: 'Work', method: 'browser' };
  expect((await post(await serve(false), 'claude-cli/accounts', add)).status).toBe(404);
  const { id } = await (await post(on, 'claude-cli/accounts', add)).json() as { id: string };
  const status = async () => (await (await post(on, 'claude-cli/accounts', { action: 'status', id })).json() as { login: { state: string; url?: string } }).login;
  await until('a sign-in link', async () => !!(await status()).url);
  await post(on, 'claude-cli/accounts', { action: 'submit', id, code: 'good-code#stub' });
  await until('signed in', async () => (await status()).state === 'completed');

  expect((await post(on, 'openai/accounts', { action: 'add', label: 'Work', value: 'sample-work-api-key' })).status).toBe(200);
  for (const path of ['codex-cli/install', 'codex-cli/login', 'acp-kiro/accounts', 'acp-kiro/install', 'agents']) expect((await post(on, path, {})).status, path).toBe(404);
});

it('compresses opted-in text transfers without changing previews, downloads, or errors', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { daemon } = await startInProcess(home);
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const read = (route: string, name: string, encoding = 'gzip') => fetch(url + '/v1/library/' + route + '?path=' + encodeURIComponent(name), {
    headers: { ...auth(token), 'accept-encoding': encoding },
  });
  const html = '<p>é</p>'.repeat(5000);
  writeFileSync(home.file('été.HTML'), html);
  const saved = await read('content', 'été.HTML');
  expect(saved.headers.get('content-encoding')).toBe('gzip');
  expect(saved.headers.has('content-length')).toBe(false);
  expect(await saved.text()).toBe(html);
  const preview = await read('preview', 'été.HTML');
  expect(preview.headers.get('content-encoding')).toBe('gzip');
  expect(await preview.json()).toMatchObject({ preview: { kind: 'text', text: html } });
  for (const encoding of ['identity', 'gzip, deflate']) {
    const plain = await read('content', 'été.HTML', encoding);
    expect(plain.headers.has('content-encoding')).toBe(false);
    expect(plain.headers.get('content-length')).toBe(String(Buffer.byteLength(html)));
    expect(await plain.text()).toBe(html);
  }
  for (const [name, size] of [['small.txt', 32767], ['large.md', 8 * 1024 * 1024 + 1], ['image.jpg', 65536]] as const) {
    writeFileSync(home.file(name), Buffer.alloc(size, 42));
    const plain = await read('content', name);
    expect(plain.headers.has('content-encoding')).toBe(false);
    expect(plain.headers.get('content-length')).toBe(String(size));
    expect((await plain.arrayBuffer()).byteLength).toBe(size);
  }
  const missing = await read('preview', 'missing.txt');
  expect(missing.status).toBe(404);
  expect(missing.headers.has('content-encoding')).toBe(false);
});

it('keeps accounts separate and persists only expiring device hashes across restarts', async ({ expect }) => {
  const a = makeHome();
  const b = makeHome();
  const { daemon } = await startInProcess(a);
  const other = await startInProcess(b);
  expect(await startHomeGateway(loadAccount(a.path), daemon)).toBeNull();
  await initHome(a.path, email, password, 0);
  await initHome(b.path, email, password, 0);
  const first = await start(a, daemon);
  const second = await start(b, other.daemon);
  const { token, account } = await signIn(first.url);
  expect(account).toEqual({ email, id: first.accountId });
  expect(token).not.toEqual(daemon.token);
  expect((await signIn(second.url)).account.id).not.toBe(account.id);
  expect((await call(second.url, token, '/v1/home/account')).status).toBe(401);
  expect((await call(first.url, daemon.token, '/v1/health')).status).toBe(401);
  expect((await call(daemon.url, token, '/v1/health')).status).toBe(401);
  const path = join(a.path, 'home-account.json');
  expectPrivateFile(path);
  for (const secret of [token, password, daemon.token]) expect(readFileSync(path, 'utf8')).not.toContain(secret);

  first.close();
  const { url } = await start(a, daemon);
  const identity = await call(url, token, '/v1/home/account');
  expect(identity.headers.get('cache-control')).toBe('no-store');
  expect(await identity.json()).toEqual({ account });
  const original = Date.now();
  const now = vi.spyOn(Date, 'now').mockReturnValue(original + 15 * 24 * 60 * 60 * 1000);
  try {
    expect((await call(url, token, '/v1/home/account')).status).toBe(401);
  } finally {
    now.mockRestore();
  }
});

it('ends only the revoked stream, keeps the other device live and closes all on shutdown', async ({ expect, onTestFinished }) => {
  const home = makeHome();
  const { daemon, api } = await startInProcess(home);
  await initHome(home.path, email, password, 0);
  const gateway = await start(home, daemon);
  const { url } = gateway;
  const first = await signIn(url);
  const second = await signIn(url);
  expect(first.token).not.toBe(second.token);
  const watch = async (token: string) => {
    const signal = AbortSignal.timeout(5000);
    const response = await fetch(url + '/v1/stream', { headers: auth(token), signal });
    const reader = response.body!.getReader();
    onTestFinished(() => reader.cancel().catch(() => {}));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    return {
      async expectDisconnected() {
        await expect(reader.read()).rejects.toThrow();
        signal.throwIfAborted();
      },
      async nextEvent() {
        const decoder = new TextDecoder();
        let buffered = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error('the stream ended before the event');
          buffered += decoder.decode(value, { stream: true });
          const frames = buffered.split('\n\n');
          buffered = frames.pop() ?? '';
          for (const frame of frames) {
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (data) return JSON.parse(data.slice(6)) as { sessionId: string };
          }
        }
      },
    };
  };
  const one = await watch(first.token);
  const two = await watch(second.token);
  expect(await (await call(url, first.token, '/v1/home/session', 'DELETE')).json()).toEqual({ ok: true });
  await one.expectDisconnected();
  expect((await call(url, first.token, '/v1/health')).status).toBe(401);
  const created = await api.call<{ id: string }>('POST', '/v1/sessions', { title: 'remote work' });
  expect((await two.nextEvent()).sessionId).toBe(created.id);
  gateway.close();
  await two.expectDisconnected();
  const next = await start(home, daemon);
  expect((await call(next.url, first.token, '/v1/health')).status).toBe(401);
  expect((await call(next.url, second.token, '/v1/health')).status).toBe(200);
});

it('uses Home’s own GitHub connection for catalogs and keeps the owners of routines private', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { daemon } = await startInProcess(home);
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  expect((await call(url, token, '/v1/routine-owners', 'POST')).status).toBe(404);
  const response = await call(url, token, '/v1/skill-packs/refresh', 'POST');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    catalogs: [], downloads: [], problems: [{ message: expect.stringContaining('Skydocked Home') }],
  });
});

it('lets a signed-in device collect due reminders, and nothing near that route', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { api, daemon } = await startInProcess(home);
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const post = async (path: string, input: object) => {
    const response = await fetch(url + path, { headers: auth(token), method: 'POST', body: JSON.stringify(input) });
    return { status: response.status, body: await response.json() as unknown };
  };
  const profile = { id: 'pip', name: 'Pip', about: '', shape: 'bean', color: 'purple', language: 'English', tasks: [], suggestions: [], voice: { name: 'Alice', speed: 1, source: 'kokoro', id: 'bf_alice' } };
  const bot = { id: 'pip', name: 'Pip', instructions: '', selection: null, profile };
  const { byBot } = await api.call<{ byBot: { pip: string } }>('PUT', '/v1/home/profile', { revision: 0, bots: [bot] });
  const chat = new Session(api, byBot.pip);
  await chat.send('Hello');
  const message = (await chat.events()).find((event) => event.kind === 'turn_started')!.seq;
  const plan = { source: { message }, owner: 'Me', label: 'Bring the slip', at: Date.now() + 3_600_000, timezone: 'UTC', kind: 'remind' };
  expect((await post(`/v1/sessions/${chat.id}/reminders`, { bot: 'pip', action: { kind: 'save', plan } })).status).toBe(200);
  const claim = '/v1/reminders/claim';
  // The delay shows that the answer is about the reminder above.
  expect(await post(claim, {})).toEqual({ status: 200, body: { bots: [], delay: expect.any(Number) } });
  expect((await fetch(url + claim, { method: 'POST', body: '{}' })).status).toBe(401);
  expect((await call(url, token, claim)).status).toBe(404);
  for (const path of ['/v1/reminders', claim + '/other', claim + '?bot=pip']) expect((await post(path, {})).status, path).toBe(404);
});

it('holds queued text on sign-out until a device of the same account resumes it', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { daemon, api } = await startInProcess(home);
  const url = daemon.homeUrl!;
  const first = await signIn(url);
  const second = await signIn(url);
  const session = await Session.create(api);
  await session.send(toolCall('write_file', { path: 'before.txt', content: 'synthetic' }));
  const path = `/v1/sessions/${session.id}/follow-ups`;
  const message = { id: 'after-switch', text: 'After signing out' };
  const post = (route: string, token: string, body: unknown) => fetch(url + route, {
    method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  expect((await post(path, first.token, message)).status).toBe(202);
  expect((await call(url, first.token, '/v1/home/session', 'DELETE')).status).toBe(200);
  expect((await post(path + '/state', first.token, { paused: false })).status).toBe(401);
  await session.decideNext('approve');
  expect(await (await call(url, second.token, path)).json()).toMatchObject({ paused: true, messages: [message] });
  expect((await session.events()).filter(({ kind }) => kind === 'turn_started')).toHaveLength(1);
  expect((await post(path + '/state', second.token, { paused: false })).status).toBe(200);
  await until('the same account to resume a follow-up', async () => (await session.events()).some((event) =>
    event.kind === 'turn_started' && event.turnId === message.id));
});

it('limits sign-ins for the whole Home and hides whether the email exists', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { url } = await start(home, { url: 'http://127.0.0.1:1', token: 'unused' });
  const wrongEmail = await login(url, { email: 'someone@example.net', password });
  const wrongPassword = await login(url, { email, password: 'wrong' });
  expect(wrongEmail.status).toBe(401);
  expect(wrongPassword.status).toBe(401);
  expect(await wrongEmail.json()).toEqual(await wrongPassword.json());
  for (let i = 0; i < 4; i++) expect((await login(url, {})).status).toBe(401);
  expect((await login(url)).status).toBe(429);
});

function rawStatus(url: string, token: string, method: string, path: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    request(url, { path, method, headers: auth(token) }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject).end();
  });
}

it('checks raw paths and methods before forwarding, streams imports and refuses redirects and unrelated headers', async ({ expect }) => {
  const home = makeHome();
  const secret = 'local daemon token';
  const seen: string[] = [];
  const daemon = createServer(async (req, res) => {
    const path = req.url ?? '';
    if (path.startsWith('/identity?nonce=')) {
      const nonce = path.split('=')[1];
      return res.end(createHmac('sha256', secret).update(`${nonce}:${req.socket.localPort}`).digest('hex'));
    }
    seen.push(path);
    if (path === '/v1/sessions') return res.writeHead(307, { location: '/v1/cloud' }).end();
    if (path === '/v1/library/content?path=cut.txt') {
      return res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 65536 }).end(Buffer.alloc(32768));
    }
    res.setHeader('set-cookie', 'should-not-pass=yes');
    res.end(JSON.stringify({
      authorized: req.headers.authorization === 'Bearer ' + secret, cookie: req.headers.cookie, forwarded: req.headers['x-forwarded-for'],
      cursor: req.headers['last-event-id'], name: req.headers['x-attachment-name'], type: req.headers['content-type'], length: (await text(req)).length,
    }));
  });
  const upstream = await listen(daemon, 0);
  onFileFinished(async () => daemon.close());
  await initHome(home.path, email, password, 0);
  const { url } = await start(home, { url: upstream, token: secret });
  const { token } = await signIn(url);
  for (const [method, path] of [
    ['PUT', '/v1/agents'], ['PUT', '/v1/agents?overwrite=true'], ['GET', '/v1/cloud'], ['POST', '/v1/home/move'],
    ['POST', '/v1/home/profile'], ['GET', '/v1/home/import'], ['GET', '/v1/home/other'], ['POST', '/v1/home/cancel/'],
    ['POST', '/v1/providers/codex-cli/accounts'], ['POST', '/v1/providers/openai/accounts'],
    ['GET', '/identity'], ['POST', '/v1/providers/codex/install'], ['GET', '/v1/boxes'], ['GET', '/v1/vault'],
    ['GET', '/v1/sessions/%2e%2e/cloud'], ['GET', '/v1/sessions/../cloud'], ['GET', '/v1/sessions//x'],
    ['GET', '/v1/sessions/%2Ffoo'], ['GET', '/v1/sessions/%252f'], ['GET', '/v1/sessions/%zz'], ['GET', '/v1/sessions/..\\cloud'],
    ['POST', '/v1/voice-calls/id/stream'], ['GET', '/v1/voice-calls/id/end'], ['GET', '/v1/voice-calls/id/other'],
    ['GET', '//example.net/v1/sessions'], ['GET', 'http://example.net/v1/sessions'],
  ] as const) expect(await rawStatus(url, token, method, path), path).toBe(404);
  expect(seen).toEqual([]);
  const redirected = await call(url, token, '/v1/sessions');
  expect(redirected.status).toBe(502);
  expect(redirected.headers.has('location')).toBe(false);
  expect(seen).toEqual(['/v1/sessions']);
  const cut = fetch(url + '/v1/library/content?path=cut.txt', { headers: { ...auth(token), 'accept-encoding': 'gzip' } });
  await expect(cut.then((response) => response.arrayBuffer())).rejects.toThrow();
  const body = JSON.stringify({ data: 'x'.repeat(2 ** 21) });
  const imported = await fetch(url + '/v1/home/import', {
    method: 'POST', body,
    headers: {
      ...auth(token), cookie: 'private', 'x-forwarded-for': 'private', 'last-event-id': '17',
      'content-type': 'application/octet-stream', 'x-attachment-name': 'private',
    },
  });
  expect(await imported.json()).toEqual({ authorized: true, cursor: '17', type: 'application/json', length: body.length });
  expect(imported.headers.has('set-cookie')).toBe(false);
  for (const [method, path] of [['GET', '/v1/home/revision'], ['GET', '/v1/home/profile'], ['PUT', '/v1/home/profile'], ['POST', '/v1/home/cancel'], ['GET', '/v1/agents']] as const) {
    expect((await call(url, token, path, method)).status).toBe(200);
  }
});

it('saves an API key for every key provider on an opted-in private Home', async ({ expect }) => {
  const kinds = [...Object.keys(HOSTED), 'gemini', 'anthropic'];
  const services = createServer((_, response) => response.writeHead(404).end('{}'));
  const baseURL = await listen(services, 0);
  onFileFinished(async () => { services.closeAllConnections(); services.close(); });
  const home = makeHome({ providers: kinds.map((kind) => ({ kind, baseURL })) });
  await initHome(home.path, email, password, 0);
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', '1');
  const { daemon } = await startInProcess(home, undefined, { cliFolders: [] }).finally(() => vi.unstubAllEnvs());
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const add = (provider: string) => fetch(`${url}/v1/providers/${provider}/accounts`, {
    method: 'POST', headers: auth(token), body: JSON.stringify({ action: 'add', value: 'sample-work-api-key' }),
  });
  for (const provider of kinds) {
    expect((await add(provider)).status, provider).toBe(200);
  }
  const { accounts } = await (await call(url, token, '/v1/providers?configured=0')).json() as { accounts: { provider: string; label: string }[] };
  expect(accounts).toContainEqual(expect.objectContaining({ provider: 'openrouter', label: 'API key' }));
  expect((await add('ollama')).status).toBe(404);
  const override = await fetch(`${url}/v1/providers/openai/accounts`, {
    method: 'POST', headers: auth(token), body: JSON.stringify({ action: 'add', endpoint: baseURL }),
  });
  expect(override.status).toBe(403);
  const check = await fetch(`${url}/v1/providers/openai/accounts`, {
    method: 'POST', headers: auth(token), body: JSON.stringify({ action: 'check', id: 'primary' }),
  });
  expect(check.status).toBe(403);
});

it('says that the owner of a private Home has not opted in, and refuses every account change', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { daemon } = await startInProcess(home);
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  expect(await (await call(url, token, '/v1/providers')).json()).toMatchObject({ privateHomeCli: false });
  for (const path of ['openrouter/accounts', 'claude-cli/accounts', 'acp-kiro/accounts', 'acp-kiro/install', 'agents']) {
    expect((await call(url, token, `/v1/providers/${path}`, 'POST')).status, path).toBe(404);
  }
});

it.runIf(process.platform === 'linux')('offers coding agents on an opted-in private Home, and only sign-ins that work from another device', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', '1');
  const { daemon } = await startInProcess(home).finally(() => vi.unstubAllEnvs());
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const { agents } = await (await call(url, token, '/v1/providers')).json() as { agents: { provider: string; methods: string[] }[] };
  expect(agents.find(({ provider }) => provider === 'acp-kiro')?.methods).toEqual(['device']);
  expect(agents.find(({ provider }) => provider === 'acp-gemini')?.methods).toEqual([]);
  const add = (provider: string, method: string) => fetch(`${url}/v1/providers/${provider}/accounts`, { method: 'POST', headers: auth(token), body: JSON.stringify({ action: 'add', method }) });
  expect((await add('acp-gemini', 'browser')).status).toBe(403);
  expect((await add('acp-no-such-agent', 'device')).status).not.toBe(200);
  for (const [method, path] of [['POST', 'agents'], ['DELETE', 'agents/acp-my-agent']] as const) expect((await call(url, token, `/v1/providers/${path}`, method)).status, path).toBe(404);
});

it('offers isolated CLI accounts only on an opted-in private Home', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const stubs = installStubs(home, { claude: { signedIn: false } });
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', '1');
  const { daemon } = await startInProcess(home, undefined, { cliFolders: [stubs.directory] }).finally(() => vi.unstubAllEnvs());
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const root = '/v1/providers';
  const route = root + '/codex-cli/accounts';
  const change = (body: unknown) => fetch(url + route, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
  expect((await fetch(url + route, { method: 'POST' })).status).toBe(401);
  const read = async (session: string) => (await call(url, session, root)).json() as Promise<{ cli: unknown[]; accounts: unknown[] }>;
  const overview = await read(token);
  expect(overview).toMatchObject({ privateHomeCli: true });
  expect((await change({ action: 'login', id: 'primary', method: 'device' })).status).toBe(400);
  expect((await change({ action: 'add', label: 'Test', method: 'browser' })).status).toBe(403);
  expect(overview.cli).toContainEqual(expect.objectContaining({ provider: 'claude-cli', methods: ['browser'], install: null }));
  const claude = async (body: unknown) => {
    const response = await fetch(url + root + '/claude-cli/accounts', { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ id: string; login: { state: string; url?: string } }>;
  };
  const { id } = await claude({ action: 'add', label: 'Work', method: 'browser' });
  const status = async () => (await claude({ action: 'status', id })).login;
  await until('a sign-in link', async () => !!(await status()).url);
  await claude({ action: 'submit', id, code: 'good-code#stub' });
  await until('signed in', async () => (await status()).state === 'completed');
  const second = await signIn(url);
  const shared = await read(second.token);
  expect(shared.accounts).toContainEqual(expect.objectContaining({ id, isDefault: true }));
  if (process.platform !== 'win32') {
    renameSync(join(stubs.directory, 'claude'), join(stubs.directory, 'disabled'));
    expect((await read(token)).cli).toContainEqual(expect.objectContaining({ provider: 'claude-cli', methods: [], install: null }));
  }
  await claude({ action: 'remove', id });
  expect((await read(second.token)).accounts).not.toContainEqual(expect.objectContaining({ id }));
  for (const path of ['codex-cli/install', 'codex-cli/login', 'ollama/accounts', 'agents', 'codex-cli/accounts?x=1']) {
    expect((await call(url, token, root + '/' + path, 'POST')).status).toBe(404);
  }
});

it.for([false, true])('private Home advertises only authorized infrastructure and settings (opt-in %s)', async (enabled, { expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_CLI', enabled ? '1' : '0');
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_BOXES', enabled ? '1' : '0');
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_PERMISSIONS', enabled ? '1' : '0');
  const { daemon } = await startInProcess(home).finally(() => vi.unstubAllEnvs());
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const get = (path: string) => call(url, token, '/v1/' + path);
  expect(await (await get('home/capabilities')).json()).toMatchObject({ deployment: 'private', boxes: enabled, byoBoxes: enabled, vault: true, editPermissions: enabled });
  for (const route of ['usage-limits', 'permissions']) expect((await get(route)).status, route).toBe(200);
  const putLimit = (input: object) => fetch(url + '/v1/usage-limits', { headers: auth(token), method: 'PUT', body: JSON.stringify(input) });
  expect((await putLimit({ model: null })).status).toBe(403);
  expect((await putLimit({ kind: 'bot', id: 'pip', tokens: 1000 })).status).toBe(200);
  expect(await (await get('usage-limits')).json()).toMatchObject({ models: [], limits: [{ kind: 'bot', id: 'pip', tokens: 1000 }] });
  for (const path of ['/v1/providers/openai/key', '/v1/speech-providers/openai/key']) {
    expect((await call(url, token, path, 'PUT')).status, path).toBe(enabled ? 400 : 404);
    expect((await call(url, token, path + '?override=1', 'PUT')).status).toBe(404);
  }
  for (const route of ['boxes', 'boxes/placement', 'byo-boxes']) expect((await get(route)).status, route).toBe(enabled ? 200 : 404);
  for (const route of ['boxes/hosts/my/boxes/foo/connect', 'boxes/placement/bots/pip/screen', 'boxes/hosts/check?override=1', 'vault/backup', 'home/vault/other']) {
    expect((await call(url, token, '/v1/' + route, 'POST')).status, route).toBe(404);
  }
  expect((await call(url, token, '/v1/permissions', 'PUT')).status).toBe(enabled ? 400 : 403);
});

it('keeps Home Vault separate from Bot tools and rejects stale sessions', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const value = 'test-only-vault-synthetic-value';
  const received: string[] = [];
  let release!: () => void;
  const pendingProbe = new Promise<void>((resolve) => { release = resolve; });
  const { daemon, api } = await startInProcess(home, undefined, { vaultFetch: async (_url, init) => {
    received.push(new Headers(init?.headers).get('authorization') ?? '');
    await pendingProbe;
    return new Response(value);
  } });
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const client = randomUUID();
  const act = (body: unknown) => fetch(url + '/v1/home/vault', { method: 'POST', headers: auth(token), body: JSON.stringify({ client, input: body }) });
  const unlock = { action: 'unlock', passphrase: 'a disposable passphrase' };
  const opened = await act(unlock);
  expect(opened.status).toBe(200);
  const { session } = await opened.json() as { session: string };
  const other = await signIn(url);
  const crossDevice = await fetch(url + '/v1/home/vault', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ client, input: { session, action: 'list' } }) });
  expect(crossDevice.status).toBe(403);
  const added = await act({ session, action: 'add', entry: { category: 'api_key', name: 'WORK_KEY', value, provider: 'github' } });
  const { id } = await added.json() as { id: string };
  expect(id).toBeTruthy();
  expect(await api.call('GET', '/v1/vault')).toMatchObject({ entries: [] });
  const bot = await Session.create(api);
  await bot.send(toolCall('vault_list', {}));
  const results = await bot.results();
  expect(results[0]?.output).toContain('nothing in the Vault matches');
  expect(JSON.stringify(results)).not.toContain(value);
  expect(await (await act({ session, action: 'list' })).text()).not.toContain(value);
  const pending = act({ session, action: 'test', id });
  await until('a pending key check', async () => received.length === 1);
  expect((await act({ session, action: 'list' })).status).toBe(200);
  release();
  expect(await (await pending).json()).toEqual({ result: 'works', message: 'GitHub accepted this key.' });
  expect(received).toEqual(['Bearer ' + value]);
  expect((await act({ session, action: 'lock' })).status).toBe(200);
  expect((await act({ session, action: 'test', id })).status).toBe(403);
  expect((await act({ ...unlock, passphrase: 'incorrect passphrase' })).status).toBe(403);
  const next = await (await act(unlock)).json() as { session: string };
  expect(await (await act({ ...next, action: 'list' })).json()).toMatchObject({ entries: [{ id, title: 'WORK_KEY' }] });
  expect((await act({ ...next, action: 'remove', id })).status).toBe(200);
  expect((await act({ ...next, action: 'test', id })).status).toBe(404);
  expect(received).toHaveLength(1);
  expect((await call(url, token, '/v1/home/session', 'DELETE')).status).toBe(200);
  const again = await signIn(url);
  const retry = (body: object) => fetch(url + '/v1/home/vault', { method: 'POST', headers: auth(again.token), body: JSON.stringify({ client, input: body }) });
  expect((await retry({ ...next, action: 'list' })).status).toBe(403);
  for (let n = 0; n < 6; n++) expect((await retry({ ...unlock, passphrase: 'incorrect passphrase' })).status).toBe(403);
  expect((await retry(unlock)).status).toBe(429);
});
