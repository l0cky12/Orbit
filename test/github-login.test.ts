import { afterEach, it, onTestFinished, vi } from 'vitest';
import { CliRunner } from '../src/cli-runner.js';
import { loadConfig } from '../src/config.js';
import { McpServers } from '../src/mcp.js';
import { CliAccounts } from '../src/mcp/cli-accounts.js';
import { Connectors } from '../src/mcp/connectors.js';
import { GITHUB_URL, presets } from '../src/mcp/presets.js';
import { ConnectorStore } from '../src/mcp/store.js';
import { Secrets } from '../src/secrets.js';
import { makeHome, until } from './helpers.js';
import { MockHttpMcp } from './mock-http-mcp.js';

const token = 'gho_mock_device_access_token';
const device = { device_code: 'private-device-code', user_code: 'ABCD-EFGH', interval: 1, expires_in: 30 };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup(hasOpenCall = () => false) {
  const home = makeHome();
  const config = loadConfig(home.path);
  const log = { info() {}, error() {} };
  const secrets = new Secrets({});
  const mcp = new McpServers({ config, secrets, log, wasApproved: () => false });
  const connectors = new Connectors({
    config, log, mcp, secrets, presets,
    store: new ConnectorStore(home.path),
    cliAccounts: new CliAccounts(new CliRunner(home.path)),
    hasOpenCall,
  });
  onTestFinished(async () => {
    await connectors.close();
    await mcp.close();
  });
  vi.stubEnv('SKYDOCKED_GITHUB_BROKER', undefined);
  vi.stubEnv('SKYDOCKED_GITHUB_CLIENT_ID', 'skydocked-test');
  connectors.add({ preset: 'github', values: {} });
  return { connectors, home };
}

it.for([undefined, '', '   ', '\n\t', '\u00a0'])('offers gh and a token when the GitHub client ID is %j', (clientId, { expect }) => {
  const { connectors } = setup();
  vi.stubEnv('SKYDOCKED_GITHUB_CLIENT_ID', clientId);
  expect(connectors.overview().presets.find(({ id }) => id === 'github')).toMatchObject({
    cli: { program: 'gh', command: 'gh auth login' },
    fields: [{ name: 'token', secret: true }],
    setupUrl: 'https://github.com/settings/personal-access-tokens/new',
  });
});

it('verifies the device grant before using it for GitHub REST and MCP', async ({ expect }) => {
  const mock = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: `Bearer ${token}` } });
  const { connectors, home } = setup();
  const send = fetch;
  const forms: URLSearchParams[] = [];
  let authorization: string | null = null;
  vi.stubGlobal('fetch', (url: string | URL, init: RequestInit) => {
    if (String(url) === GITHUB_URL) return send(mock.url, init);
    if (String(url) === 'https://api.github.com/user') {
      authorization = new Headers(init.headers).get('authorization');
      return Response.json({ login: 'octocat' });
    }
    forms.push(new URLSearchParams(String(init.body)));
    if (String(url) === 'https://github.com/login/device/code') return Response.json(device);
    if (String(url) !== 'https://github.com/login/oauth/access_token') throw new Error('unexpected request');
    return Response.json(forms.length === 2 ? { error: 'authorization_pending' } : { access_token: token });
  });
  await until('unsigned GitHub connector', () => connectors.view('github').status === 'needs_sign_in');
  const view = await connectors.startLogin('github');
  expect(view.login).toMatchObject({ state: 'pending', url: 'https://github.com/login/device', userCode: device.user_code });
  expect(JSON.stringify(view)).not.toContain(device.device_code);
  await until('GitHub MCP', () => connectors.view('github').status === 'connected');
  expect(forms.map((form) => Object.fromEntries(form))).toEqual([
    { client_id: 'skydocked-test', scope: 'repo read:org' },
    ...Array(2).fill({ client_id: 'skydocked-test', device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  ]);
  expect(authorization).toBe(`Bearer ${token}`);
  expect(connectors.view('github')).toMatchObject({ login: null, server: { auth: { signedIn: true, account: 'octocat' } } });
  expect(JSON.stringify(connectors.overview())).not.toContain(token);
  authorization = null;
  await connectors.githubSession().send('https://api.github.com/user');
  expect(authorization).toBe('Bearer ' + token);
  const saved = new ConnectorStore(home.path);
  expect(saved.get('github')?.server).toMatchObject({ auth: { account: 'octocat', tokens: { access_token: token } } });
  saved.close();
});

it.for(['access_denied', 'expired_token', 'timeout'])('ends GitHub sign-in on %s', async (error, { expect }) => {
  const { connectors } = setup();
  vi.stubGlobal('fetch', (url: string) => Response.json(url.endsWith('/code') ? { ...device, expires_in: error === 'timeout' ? 1 : 30 } : { error }));
  await connectors.startLogin('github');
  await until('failed sign-in', () => connectors.view('github').login?.state === 'failed');
  expect(connectors.view('github').login).toMatchObject({ url: null, error: expect.stringMatching(/denied|expired|too long/) });
  expect(() => connectors.githubSession()).toThrow('not connected');
});

it('ignores a replaced approval and cancels only the current attempt', async ({ expect }) => {
  const { connectors } = setup();
  let answer: (response: Response) => void = () => {};
  const profile = new Promise<Response>((resolve) => (answer = resolve));
  let checking = false;
  vi.stubGlobal('fetch', (url: string) => {
    if (url.endsWith('/user')) {
      checking = true;
      return profile;
    }
    return Response.json(url.endsWith('/code') ? device : { access_token: token });
  });
  await connectors.startLogin('github', { attempt: 'old' });
  await until('GitHub profile request', () => checking);
  await connectors.startLogin('github', { attempt: 'new' });
  answer(Response.json({ login: 'old-user' }));
  await new Promise((resolve) => setImmediate(resolve));
  expect(() => connectors.cancelLogin('github', 'old')).toThrow('no sign-in');
  expect(connectors.cancelLogin('github', 'new')).toMatchObject({ login: null, server: { auth: { signedIn: false } } });
});

it('still reads the client ID from the old variable', ({ expect }) => {
  const { connectors } = setup();
  vi.stubEnv('SKYDOCKED_GITHUB_CLIENT_ID', undefined);
  const command = () => connectors.overview().presets.find(({ id }) => id === 'github');
  const without = command();
  vi.stubEnv('ORBIT_GITHUB_CLIENT_ID', 'skydocked-test');
  expect(command()).not.toEqual(without);
});

it('explains missing daemon configuration before contacting GitHub', async ({ expect }) => {
  const { connectors } = setup();
  vi.stubEnv('SKYDOCKED_GITHUB_CLIENT_ID', undefined);
  await expect(connectors.startLogin('github')).rejects.toThrow('SKYDOCKED_GITHUB_CLIENT_ID');
});

it('refuses a new account if a tool call opens while GitHub waits for approval', async ({ expect }) => {
  let pending = false;
  const { connectors } = setup(() => pending);
  vi.stubGlobal('fetch', (url: string) => {
    if (url.endsWith('/user')) return Response.json({ login: 'another-account' });
    return Response.json(url.endsWith('/code') ? device : { access_token: token });
  });
  await connectors.startLogin('github');
  pending = true;
  await until('refused account change', () => connectors.view('github').login?.state === 'failed');
  expect(connectors.view('github').login?.error).toContain('open call');
  expect(() => connectors.githubSession()).toThrow('not connected');
});

it('keeps each trigger poll on its original GitHub connection and never falls back to a custom token', async ({ expect }) => {
  const { connectors } = setup();
  vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }));
  connectors.remove('github');
  connectors.add({ name: 'custom', server: { type: 'http', url: GITHUB_URL, auth: { type: 'token', header: 'Authorization', token: 'old-custom-token' } } });
  connectors.add({ preset: 'github', values: { token } });
  const session = connectors.githubSession();
  expect(session.current()).toBe(true);
  connectors.remove('github');
  expect(session.current()).toBe(false);
  await expect(session.send('https://api.github.com/user')).rejects.toThrow('changed');
  expect(() => connectors.githubSession()).toThrow('not connected');
});
