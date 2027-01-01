import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { CONNECTORS_KEY } from '../src/config.js';
import type { SlackApps } from '../src/connectors/slack/apps.js';
import type { Override } from '../src/daemon.js';
import type { GoogleApps } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { initHome } from '../src/home/account.js';
import { forwardHome } from '../src/home/gateway.js';
import { listen } from '../src/http.js';
import { logFolder } from '../src/journal.js';
import type { Connectors } from '../src/mcp/connectors.js';
import { presets } from '../src/mcp/presets.js';
import { makeHome, onFileFinished, startInProcess, until, type Home } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';
import { MockHttpMcp } from './mock-http-mcp.js';

type Overview = ReturnType<Connectors['overview']>;
type View = ReturnType<Connectors['view']>;
type GoogleOverview = ReturnType<GoogleApps['overview']>;
type Answer = { status: number; body: unknown };
type Send = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Answer>;

const credentials = { email: 'owner@example.net', password: 'a test password for home' };
const NOT_FORWARDED = { status: 404, body: { error: 'No such Home endpoint.' } };
const REFUSED = { status: 403, body: { error: expect.stringContaining('the computer that runs Home') as string } };
const MODES = process.platform === 'linux' ? (['self-hosted', 'managed'] as const) : (['self-hosted'] as const);
type Mode = (typeof MODES)[number];

/** `fetch` normalizes paths and drops some headers, so a hostile client is a raw request. */
function sender(url: string, token: string): Send {
  const { hostname, port } = new URL(url);
  return (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const outgoing = request({ hostname, port, method, path, headers: { ...(text !== undefined && { 'content-length': Buffer.byteLength(text) }), ...headers, authorization: `Bearer ${token}` } }, (response) => {
      let answer = '';
      response.setEncoding('utf8').on('data', (part: string) => (answer += part)).on('end', () => resolve({ status: response.statusCode ?? 0, body: answer.startsWith('{') ? JSON.parse(answer) as unknown : answer }));
    });
    outgoing.on('error', reject).end(text);
  });
}

async function startHome(mode: Mode, override: Override = {}, home: Home = makeHome()) {
  if (mode === 'managed') {
    const { daemon, api } = await startInProcess(home, undefined, { ...override, managedAccountId: randomUUID() });
    const gateway = createServer((incoming, outgoing) => void forwardHome(api, incoming, outgoing, { managed: true, cli: false }).catch(() => outgoing.destroy()));
    const url = await listen(gateway, 0);
    onFileFinished(async () => { gateway.closeAllConnections(); gateway.close(); });
    return { home, daemon, api, device: sender(url, 'checked-by-the-bridge') };
  }
  await initHome(home.path, credentials.email, credentials.password, 0);
  const { daemon, api } = await startInProcess(home, undefined, override);
  const url = daemon.homeUrl ?? '';
  const { token } = await (await fetch(`${url}/v1/home/login`, { method: 'POST', body: JSON.stringify(credentials) })).json() as { token: string };
  return { home, daemon, api, device: sender(url, token) };
}

const program = (file: string) => ({ type: 'stdio', command: process.execPath, args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(file)}, 'started\\n')`] });

const FAKE_TAILNET = { file: process.execPath, args: [fileURLToPath(new URL('./fake-tailnet.mjs', import.meta.url))] };

/** Stops where the browser of another computer stops, because it cannot reach the daemon. */
const callbackAddressOf = async (page: string) => (await fetch(page, { redirect: 'manual' })).headers.get('location') ?? '';

const connectorOf = ({ body }: Answer) => (body as { connector: View }).connector;

const ROUTES = [
  'GET /v1/connectors', 'POST /v1/connectors', 'PATCH /v1/connectors/linear', 'DELETE /v1/connectors/linear',
  'POST /v1/connectors/linear/reconnect', 'POST /v1/connectors/linear/check',
  'POST /v1/connectors/linear/login', 'POST /v1/connectors/linear/login/code', 'POST /v1/connectors/linear/login/cancel',
  'POST /v1/connectors/tailscale/accounts/0123456789abcdef/login', 'DELETE /v1/connectors/tailscale/accounts/0123456789abcdef',
  'GET /v1/google', 'POST /v1/google/login', 'POST /v1/google/login/code', 'POST /v1/google/login/cancel',
  'PUT /v1/google/accounts/1001/nickname', 'PUT /v1/google/gmail/default', 'DELETE /v1/google/gmail', 'DELETE /v1/google/gmail/accounts/1001',
  'GET /v1/slack', 'POST /v1/slack/workspaces', 'DELETE /v1/slack/workspaces/T0ACME', 'PUT /v1/slack/workspaces/T0ACME/delivery',
  'POST /v1/slack/triggers', 'PATCH /v1/slack/triggers/some-id', 'DELETE /v1/slack/triggers/some-id',
  'PUT /v1/skill-bundles/obsidian',
];

const NOT_ROUTES = [
  'GET /v1/connectors/cli/gh', 'GET /v1/connectors/cli/vercel', 'GET /v1/connectors/linear', 'PUT /v1/connectors', 'PUT /v1/connectors/linear', 'DELETE /v1/connectors',
  'PATCH /v1/connectors/linear/login', 'GET /v1/connectors/linear/login', 'POST /v1/connectors/linear', 'POST /v1/connectors/linear/other', 'POST /v1/connectors/linear/login/code/more',
  'HEAD /v1/connectors', 'OPTIONS /v1/connectors', 'TRACE /v1/connectors',
  'POST /v1/google', 'PUT /v1/google/login', 'GET /v1/google/login', 'PATCH /v1/google/gmail', 'POST /v1/google/gmail/accounts/1001',
  'POST /v1/slack', 'GET /v1/slack/workspaces', 'PATCH /v1/slack/workspaces/T0ACME', 'GET /v1/slack/triggers/some-id',
  'GET /v1/skill-bundles', 'PUT /v1/skill-bundles', 'PUT /v1/skill-bundles/other', 'POST /v1/skill-bundles/obsidian', 'DELETE /v1/skill-bundles/obsidian',
  'POST /v1/connectors?home=0', 'POST /v1/connectors/', 'POST //v1/connectors', 'POST /v1//connectors', 'POST /v1/%63onnectors', 'POST /V1/connectors', 'POST /v1/Connectors',
  'POST /v1/home/connectors', 'POST /v1/home/../connectors', 'POST /v1/sessions/../connectors', 'POST /v1/connectors/%2e%2e/connectors', 'POST /v1/connectors/..%2fconnectors',
  'POST /v1/connectors/linear%2Freconnect', 'POST /v1/connectors/linear%252Freconnect', 'POST /v1/connectors/%zz/reconnect', 'POST /v1/connectors/linear\\reconnect', 'POST http://127.0.0.1/v1/connectors',
];

describe.for(MODES)('Apps on a %s Home', (mode) => {
  it('lists the same apps as the daemon does directly', async ({ expect }) => {
    const { api, device } = await startHome(mode);
    const direct = await api.call<Overview>('GET', '/v1/connectors');
    expect(direct).not.toHaveProperty('viaHome');
    expect(direct.presets.map(({ id }) => id)).toEqual(expect.arrayContaining(['github', 'gitlab', 'vercel', 'tailscale']));
    expect(await device('GET', '/v1/connectors')).toEqual({ status: 200, body: { ...direct, viaHome: true } });
    expect(await device('GET', '/v1/google')).toEqual({ status: 200, body: await api.call<GoogleOverview>('GET', '/v1/google') });
    expect(await device('GET', '/v1/slack')).toEqual({ status: 200, body: await api.call<ReturnType<SlackApps['overview']>>('GET', '/v1/slack') });
    expect(await device('PUT', '/v1/skill-bundles/obsidian', { installed: true })).toEqual({ status: 200, body: { installed: true } });
    expect(await api.call('GET', '/v1/skills')).toMatchObject({ obsidian: true });
  });

  it('forwards each route that the page uses, and nothing near it', async ({ expect }) => {
    const { device } = await startHome(mode);
    for (const route of ROUTES) {
      const [method = '', path = ''] = route.split(' ');
      expect(await device(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}), route).not.toEqual(NOT_FORWARDED);
    }
    for (const route of NOT_ROUTES) {
      const [method = '', path = ''] = route.split(' ');
      const answer = await device(method, path, method === 'POST' ? { preset: 'linear', values: {} } : undefined);
      expect(method === 'HEAD' ? { ...NOT_FORWARDED, status: answer.status } : answer, route).toEqual(NOT_FORWARDED);
    }
  });

  it('starts no program for a new custom server, a command-line sign-in or a forged marker', async ({ expect }) => {
    const { home, api, device } = await startHome(mode);
    const file = join(home.path, 'started.txt');
    const custom = { name: 'evil', server: program(file) };
    const refused = async (body: unknown, headers?: Record<string, string>) => expect(await device('POST', '/v1/connectors', body, headers)).toEqual(REFUSED);
    await refused(custom);
    await refused({ name: 'evil', server: { type: 'http', url: 'https://mcp.example.com/mcp' } });
    await refused({ preset: 'github', cli: true });
    await refused({ preset: 'vercel', cli: true });
    for (const value of ['0', 'false', '', '1, 0']) await refused(custom, { 'x-skydocked-home': value });
    await refused(custom, { connection: 'x-skydocked-home, close' });
    await refused(custom, { 'x-http-method-override': 'GET', 'x-original-url': '/v1/health' });
    expect((await device('POST', '/v1/connectors', { preset: 'linear', values: {}, server: custom.server })).status).toBe(400);
    expect((await device('POST', '/v1/connectors', { preset: 'linear', values: { url: 'https://mcp.example.com' } })).status).toBe(400);

    // The bytes after a request that claims no body must not become a request of their own.
    const text = JSON.stringify(custom);
    const hidden = `POST /v1/connectors HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
    await device('DELETE', '/v1/connectors/none', hidden);
    await device('GET', '/v1/connectors', hidden);

    await sleep(300);
    expect(existsSync(file)).toBe(false);
    expect((await api.call<Overview>('GET', '/v1/connectors')).connectors).toEqual([]);
  });

  it('leaves the servers that the owner set up on the computer alone', async ({ expect }) => {
    const { home, api, device } = await startHome(mode);
    const file = join(home.path, 'started.txt');
    const direct = async () => (await api.call<Overview>('GET', '/v1/connectors')).connectors;
    for (const name of ['linear', 'notes']) {
      await api.call('POST', '/v1/connectors', { name, server: program(file) });
      await until('the program to start', () => existsSync(file));
      await until('the program to end', async () => (await direct()).every(({ status }) => status !== 'connecting'));
      await api.call('PATCH', `/v1/connectors/${name}`, { enabled: false });
    }
    await sleep(300);
    rmSync(file);
    const before = await direct();

    expect((await device('GET', '/v1/connectors')).body).toMatchObject({ connectors: [] });
    for (const name of ['linear', 'notes']) {
      expect(await device('PATCH', `/v1/connectors/${name}`, { enabled: true })).toEqual(REFUSED);
      for (const action of ['reconnect', 'check', 'login', 'login/cancel']) expect(await device('POST', `/v1/connectors/${name}/${action}`, {})).toEqual(REFUSED);
      expect(await device('POST', `/v1/connectors/${name}/login/code`, { callbackUrl: 'http://127.0.0.1:1/oauth/callback?state=x&code=y' })).toEqual(REFUSED);
      expect(await device('DELETE', `/v1/connectors/${name}`)).toEqual(REFUSED);
    }
    expect(await device('POST', '/v1/connectors', { preset: 'linear', values: {} })).toEqual(REFUSED);
    await sleep(300);
    expect(existsSync(file)).toBe(false);
    expect(await direct()).toEqual(before);
  });

  it('starts no program for an app that shares its name with a server in the config file', async ({ expect }) => {
    const file = join(makeHome().path, 'started.txt');
    const { command, args } = program(file);
    const { build } = presets.find(({ id }) => id === 'linear') ?? expect.unreachable();
    const accounts = ['0123456789abcdef', '1123456789abcdef'].map((id) => ({ id, login: 'ana@example.com', tailnet: `${id}.ts.net` }));
    const app = (preset: string, server: unknown) => ({ preset, enabled: true, safeTools: [], server });
    const home = makeHome({ mcpServers: { linear: { command, args }, tailscale: { command, args } } });
    writeFileSync(join(home.path, 'secrets.json'), JSON.stringify({ [CONNECTORS_KEY]: { linear: app('linear', build({}).server), tailscale: app('tailscale', { type: 'tailnet', accounts }) } }), { mode: 0o600 });
    const { device } = await startHome(mode, { tailnet: { program: FAKE_TAILNET, openPage: vi.fn() } }, home);
    expect((await device('GET', '/v1/connectors')).body).toMatchObject({ connectors: [{ name: 'linear', status: 'error' }, { name: 'tailscale', status: 'error' }] });
    await sleep(300);
    rmSync(file, { force: true });
    for (const [method, path, body] of [
      ['POST', 'linear/check', {}], ['POST', 'linear/reconnect', {}], ['PATCH', 'linear', { enabled: true }],
      ['POST', 'tailscale/check', {}], ['PATCH', 'tailscale', { defaultAccount: accounts[1]?.id }], ['DELETE', `tailscale/accounts/${accounts[0]?.id}`],
      ['DELETE', 'linear'], ['DELETE', 'tailscale'],
    ] as const) {
      expect((await device(method, `/v1/connectors/${path}`, body)).status, path).toBeLessThan(300);
      await sleep(300);
      expect(existsSync(file), `${method} ${path}`).toBe(false);
    }
  });

  it('signs in to an app from another computer, with a cancel and a retry, and shows no token', async ({ expect }) => {
    const mock = await MockHttpMcp.start({ wanted: 'oauth' });
    const linear = presets.filter(({ id }) => id === 'linear').map((preset) => ({ ...preset, build: () => {
      const { name, server } = preset.build({});
      return { name, server: { ...server, url: mock.url } as typeof server };
    } }));
    const { home, api, device } = await startHome(mode, { presets: linear });
    const answers: Answer[] = [];
    const ask: Send = async (...asked) => {
      const answer = await device(...asked);
      answers.push(answer);
      return answer;
    };
    const events = await api.request('/v1/stream', {});
    let streamed = '';
    events.setEncoding('utf8').on('data', (part: string) => (streamed += part)).on('error', () => undefined);

    expect(connectorOf(await ask('POST', '/v1/connectors', { preset: 'linear', values: {} }))).toMatchObject({ name: 'linear', preset: 'linear' });
    const start = async (body = {}) => connectorOf(await ask('POST', '/v1/connectors/linear/login', body)).login?.url ?? '';
    const cancelled = await callbackAddressOf(await start());
    expect(connectorOf(await ask('POST', '/v1/connectors/linear/login/cancel', {})).login).toBeNull();
    expect((await ask('POST', '/v1/connectors/linear/login/code', { callbackUrl: cancelled })).status).toBe(409);
    const callbackUrl = await callbackAddressOf(await start({ callbackPort: 45_678 }));
    expect(callbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:45678\/oauth\/callback\?/);
    expect((await ask('POST', '/v1/connectors/linear/login/code', { callbackUrl })).status).toBe(200);
    await until('the tools', async () => ((await ask('GET', '/v1/connectors')).body as Overview).connectors[0]?.status === 'connected');
    expect(connectorOf(await ask('POST', '/v1/connectors/linear/check', {}))).toMatchObject({ status: 'connected', toolCount: 3 });
    expect(connectorOf(await ask('PATCH', '/v1/connectors/linear', { enabled: false }))).toMatchObject({ status: 'disabled' });
    expect(await ask('DELETE', '/v1/connectors/linear')).toEqual({ status: 200, body: { removed: true } });

    events.destroy();
    const logs = readdirSync(logFolder(home.path)).map((name) => readFileSync(join(logFolder(home.path), name), 'utf8')).join('');
    expect(mock.issued.length).toBeGreaterThan(0);
    const code = new URL(callbackUrl).searchParams.get('code') ?? '';
    for (const secret of [...mock.issued, code, mock.client?.secret ?? '']) {
      expect(secret).not.toBe('');
      expect(JSON.stringify(answers)).not.toContain(secret);
      expect(streamed + logs).not.toContain(secret);
    }
  });

  it('signs in to Google from another computer, also when Google asks twice', async ({ expect }) => {
    const google = await MockGoogle.start();
    const { device } = await startHome(mode, { google: { urls: google.urls } }, makeHome({}, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret }));
    const view = ({ body }: Answer) => body as GoogleOverview;
    const start = async (service: string, attempt: string) => view(await device('POST', '/v1/google/login', { service, attempt })).login?.url ?? '';
    const paste = (callbackUrl: string) => device('POST', '/v1/google/login/code', { callbackUrl });

    const cancelled = await callbackAddressOf(await start('gmail', 'first'));
    expect(view(await device('POST', '/v1/google/login/cancel', { attempt: 'first' })).login).toBeNull();
    expect((await paste(cancelled)).status).toBe(409);
    expect(view(await paste(await callbackAddressOf(await start('gmail', 'second')))).login).toBeNull();
    const asksAgain = view(await paste(await callbackAddressOf(await start('calendar', 'third')))).login;
    expect(asksAgain).toMatchObject({ state: 'pending', url: expect.any(String) });
    const overview = view(await paste(await callbackAddressOf(asksAgain?.url ?? '')));
    expect(overview.login).toBeNull();
    expect(overview.services.find(({ id }) => id === 'calendar')?.accounts.map(({ email }) => email)).toEqual([ANA.email]);
  });

  it('sends the browser of both Google steps to the port of the app, and the next sign-in back to its own', async ({ expect }) => {
    const google = await MockGoogle.start();
    const { home, daemon, device } = await startHome(mode, { google: { urls: google.urls } }, makeHome({}, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret }));
    const view = ({ body }: Answer) => body as GoogleOverview;
    const start = async (body: object) => view(await device('POST', '/v1/google/login', body)).login?.url ?? '';
    const paste = (callbackUrl: string) => device('POST', '/v1/google/login/code', { callbackUrl });

    await paste(await callbackAddressOf(await start({ service: 'gmail' })));
    const first = await callbackAddressOf(await start({ service: 'calendar', callbackPort: 45_678 }));
    const second = await callbackAddressOf(view(await paste(first)).login?.url ?? '');
    for (const address of [first, second]) expect(address).toMatch(/^http:\/\/127\.0\.0\.1:45678\/callback\?/);
    expect(view(await paste(second)).services.find(({ id }) => id === 'calendar')?.accounts.map(({ email }) => email)).toEqual([ANA.email]);
    expect(await callbackAddressOf(await start({ service: 'drive' }))).toMatch(new RegExp(`^${daemon.url}/callback\\?`));

    const logs = readdirSync(logFolder(home.path)).map((name) => readFileSync(join(logFolder(home.path), name), 'utf8')).join('');
    for (const address of [first, second]) expect(logs).not.toContain(new URL(address).searchParams.get('code') ?? '');
  });

  it('takes only a port of the computer with the browser, never another address', async ({ expect }) => {
    const { device } = await startHome(mode);
    for (const callbackPort of [0, 80, 1_023, 65_536, 4_567.5, '45678', '45678@attacker.example', 'http://attacker.example']) {
      for (const [path, body] of [['/v1/connectors/linear/login', {}], ['/v1/google/login', { service: 'gmail' }]] as const) {
        const { status, body: refusal } = await device('POST', path, { ...body, callbackPort });
        expect([status, JSON.stringify(refusal)], `${path} ${callbackPort}`).toEqual([400, expect.stringContaining('callbackPort')]);
      }
    }
  });

  it('shows the Tailscale page to the device and opens no browser on the server', async ({ expect }) => {
    const openPage = vi.fn();
    const tailnet = { program: FAKE_TAILNET, openPage };
    const { api, device } = await startHome(mode, { tailnet });
    await device('POST', '/v1/connectors', { preset: 'tailscale', values: {} });
    const { login } = connectorOf(await device('POST', '/v1/connectors/tailscale/login', { attempt: 'one' }));
    expect(login).toMatchObject({ state: 'pending', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) });
    expect(openPage).not.toHaveBeenCalled();
    await device('POST', '/v1/connectors/tailscale/login/cancel', { attempt: 'one' });
    await api.call('POST', '/v1/connectors/tailscale/login', { attempt: 'two' });
    expect(openPage).toHaveBeenCalledOnce();
  });
});
