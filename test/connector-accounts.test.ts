import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { CliProgram } from '../src/mcp/cli-accounts.js';
import type { Connectors } from '../src/mcp/connectors.js';
import { presets, type Preset } from '../src/mcp/presets.js';
import { call, makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';
import { MockHttpMcp } from './mock-http-mcp.js';

type View = ReturnType<Connectors['view']>;
type Overview = ReturnType<Connectors['overview']>;
type CliState = { signedIn: boolean; token?: string; broken?: string; printed?: string };

const GOOD = 'mock-good-token-71c3';
const BAD = 'mock-bad-token-90fe';
const LEAKED = 'gho_mock0leaked0token0from0a0tool';
const GOOGLE_SECRET = 'mock-google-secret-5a1d';
const PROGRAMS: CliProgram[] = ['gh', 'vercel', 'tailscale'];

const ANSWERS: Record<string, unknown> = {
  '/v2/user': { user: { username: 'mock-user', email: 'hidden@example.com' } },
  '/v2/teams': { teams: [{ id: 'team_1', slug: 'one', name: 'One', billing: 'left-out' }] },
  '/v10/projects': { projects: [{ id: 'prj_1', name: 'site', env: [{ value: 'left-out' }] }] },
  '/v7/deployments': { deployments: [{ uid: 'dpl_1', name: 'site', state: 'ERROR' }] },
  '/v13/deployments/dpl_1': { id: 'dpl_1', readyState: 'ERROR', errorMessage: 'the build failed' },
  '/v3/deployments/dpl_1/events': [
    { type: 'stdout', created: 2, payload: { text: 'second' } },
    { type: 'stdout', created: 1, text: 'first' },
  ],
  '/tailnet/-/devices': { devices: [{ id: '1', name: 'laptop.example.ts.net', nodeKey: 'left-out' }] },
  '/device/1': { id: '1', name: 'laptop.example.ts.net', nodeKey: 'left-out' },
};

const TAILSCALE_STATUS = {
  BackendState: 'Running',
  CurrentTailnet: { Name: 'mock-tailnet' },
  Self: { HostName: 'laptop', Online: true, PublicKey: 'left-out' },
  Peer: { one: { HostName: 'server', Online: false } },
};

class MockService {
  accepted = GOOD;
  status = 200;
  body: string | null = null;
  location: string | null = null;
  readonly asked: string[] = [];
  url = '';

  static async start(): Promise<MockService> {
    const mock = new MockService();
    const server = createServer(({ url = '/', headers }, response) => {
      mock.asked.push(url);
      const { pathname } = new URL(url, mock.url);
      const [status, answer] = mock.#answer(pathname, headers.authorization);
      response.writeHead(status, { 'content-type': 'application/json', ...(mock.location !== null && { location: mock.location }) }).end(mock.body ?? JSON.stringify(answer));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    onFileFinished(async () => {
      server.close();
      server.closeAllConnections();
    });
    return mock;
  }

  #answer(path: string, authorization: string | undefined): [number, unknown] {
    if (this.status !== 200) return [this.status, { message: 'the mock is busy' }];
    if (authorization === `Bearer ${this.accepted}`) return path in ANSWERS ? [200, ANSWERS[path]] : [404, { message: 'not found' }];
    return path.startsWith('/v') ? [403, { error: { code: 'forbidden', message: 'Not authorized', invalidToken: true } }] : [401, { message: 'API token invalid' }];
  }
}

const cliScript = (folder: string, program: CliProgram) => `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { signedIn, token, broken, printed = '' } = JSON.parse(readFileSync(${JSON.stringify(join(folder, `${program}.json`))}, 'utf8'));
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(1); };
const [first, second] = process.argv.slice(2);
process.stdout.write(printed);
if (broken) fail(broken);
if (${JSON.stringify(program)} === 'gh') {
  if (!signedIn) fail('no oauth token found for github.com');
  console.log(first === 'auth' ? token : 'mock-octocat');
} else if (${JSON.stringify(program)} === 'vercel') {
  if (!signedIn) fail('Error: No existing credentials found. Please run \`vercel login\`');
  const answer = ${JSON.stringify(ANSWERS)}[second.split('?')[0]];
  if (!answer) fail('Error: Not found (404)');
  console.log(JSON.stringify(answer));
} else {
  console.log(JSON.stringify(signedIn ? ${JSON.stringify(TAILSCALE_STATUS)} : { BackendState: 'NeedsLogin' }));
}
`;

/** Puts fake command-line tools in a folder of their own, so a test never runs the real ones. */
function fakeClis(programs: CliProgram[] = PROGRAMS) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'agentd-clis-')));
  onFileFinished(() => rm(folder, { recursive: true, force: true }));
  const set = (program: CliProgram, state: CliState) => writeFileSync(join(folder, `${program}.json`), JSON.stringify(state));
  for (const program of programs) {
    writeFileSync(join(folder, program), cliScript(folder, program), { mode: 0o755 });
    set(program, { signedIn: true, token: GOOD });
  }
  return { folder, set };
}

function pointedAt(service: MockService, mcp: MockHttpMcp): Preset[] {
  const moved = <Built extends ReturnType<Preset['build']>>(built: Built): Built => {
    if (built.server.type === 'stdio') return built;
    return { ...built, server: { ...built.server, url: built.server.type === 'http' ? mcp.url : service.url } };
  };
  return presets.map(({ cli, ...preset }) => ({ ...preset, build: (values) => moved(preset.build(values)), ...(cli && { cli: moved(cli) }) }));
}

async function start({ clis = fakeClis(), mcp = {} }: { clis?: ReturnType<typeof fakeClis>; mcp?: Parameters<typeof MockHttpMcp.start>[0] } = {}) {
  const service = await MockService.start();
  const github = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: `Bearer ${GOOD}` }, ...mcp });
  const home = makeHome();
  const { api, daemon } = await startInProcess(home, undefined, { presets: pointedAt(service, github), cliFolders: [clis.folder] });
  const saved = () => readFileSync(join(home.path, 'secrets.json'), 'utf8');
  return { api, daemon, clis, service, mcp: github, home, saved };
}

const overview = (api: ApiClient) => api.call<Overview>('GET', '/v1/connectors');
const settled = (api: ApiClient, name: string) =>
  until(`${name} to settle`, async () => {
    const view = (await overview(api)).connectors.find((connector) => connector.name === name);
    return view && view.status !== 'connecting' && view;
  });
async function change(api: ApiClient, method: string, path: string, body?: unknown): Promise<View> {
  const { connector } = await api.call<{ connector: View }>(method, `/v1/connectors${path}`, body);
  return settled(api, connector.name);
}
const reconnect = (api: ApiClient, name: string) => change(api, 'POST', `/${name}/reconnect`);

async function signIn(api: ApiClient, name: string): Promise<View> {
  const { connector } = await api.call<{ connector: View }>('POST', `/v1/connectors/${name}/login`);
  const response = await fetch(connector.login?.url ?? '', { redirect: 'manual' });
  await fetch(response.headers.get('location') ?? '');
  return settled(api, name);
}

async function answerOf(api: ApiClient, tool: string, input: unknown) {
  const session = await Session.create(api);
  await session.send(call(tool, input));
  await session.approveAll();
  return (await session.results()).at(-1);
}

type Started = Awaited<ReturnType<typeof start>>;
const byToken: { name: string; tools: number; refusal: string; accept(started: Started, token: string): void }[] = [
  { name: 'github', tools: 3, refusal: 'the server refused the token; replace it', accept: ({ mcp }, token) => void (mcp.wanted = { header: 'Authorization', value: `Bearer ${token}` }) },
  { name: 'vercel', tools: 5, refusal: 'Vercel refused the token; replace it', accept: ({ service }, token) => void (service.accepted = token) },
  { name: 'tailscale', tools: 2, refusal: 'Tailscale refused the token; replace it', accept: ({ service }, token) => void (service.accepted = token) },
];
const byCli: { name: string; program: CliProgram; tools: number }[] = [
  { name: 'github', program: 'gh', tools: 3 },
  { name: 'vercel', program: 'vercel', tools: 5 },
  { name: 'tailscale', program: 'tailscale', tools: 1 },
];

describe.concurrent('an account connected with a token', () => {
  it.for(byToken)('$name: connects only with a token that works, and recovers after the token stops working', async ({ name, tools, refusal, accept }, { expect }) => {
    const started = await start();
    const { api, saved } = started;
    expect(await change(api, 'POST', '', { preset: name, values: { token: BAD } })).toMatchObject({ name, status: 'needs_sign_in', error: expect.stringContaining(refusal) });
    expect(await change(api, 'PATCH', `/${name}`, { token: GOOD })).toMatchObject({ status: 'connected', error: null, toolCount: tools });
    expect(saved()).not.toContain(BAD);

    accept(started, 'mock-newer-token-22ab');
    expect(await reconnect(api, name)).toMatchObject({ status: 'needs_sign_in', error: expect.stringContaining(refusal) });
    expect(await change(api, 'PATCH', `/${name}`, { token: 'mock-newer-token-22ab' })).toMatchObject({ status: 'connected' });
    expect(JSON.stringify(await overview(api))).not.toMatch(/mock-(good|bad|newer)-token/);

    await api.call('DELETE', `/v1/connectors/${name}`);
    expect((await overview(api)).connectors).toEqual([]);
    expect(saved()).not.toContain('mock-newer-token-22ab');
  });
});

describe.concurrent('a new token', () => {
  it('is refused while a chat waits for an approval, so the call cannot run with another account', async ({ expect }) => {
    const { api, mcp } = await start();
    await change(api, 'POST', '', { preset: 'github', values: { token: GOOD } });
    const session = await Session.create(api);
    await session.send(call('mcp__github__write_note', {}));
    await expect(change(api, 'PATCH', '/github', { token: 'mock-other-account-31d0' })).rejects.toThrow('open call to github');
    await session.approveAll();
    expect((await session.results()).at(-1)).toMatchObject({ status: 'ok' });
    mcp.wanted = { header: 'Authorization', value: 'Bearer mock-other-account-31d0' };
    expect(await change(api, 'PATCH', '/github', { token: 'mock-other-account-31d0' })).toMatchObject({ status: 'connected' });
  });
});

describe.concurrent('an account connected through a command-line tool', () => {
  it.for(byCli)('$name: follows the sign-in of $program', async ({ name, program, tools }, { expect }) => {
    const { api, clis, saved } = await start();
    clis.set(program, { signedIn: false });
    expect(await change(api, 'POST', '', { preset: name, cli: true })).toMatchObject({ name, status: 'needs_sign_in', error: expect.stringContaining(`${program} is not signed in; run "`) });
    clis.set(program, { signedIn: true, token: GOOD });
    expect(await reconnect(api, name)).toMatchObject({ status: 'connected', error: null, toolCount: tools });
    clis.set(program, { signedIn: true, broken: 'the disk is full' });
    expect(await reconnect(api, name)).toMatchObject({ status: 'error', error: `${program} failed: the disk is full` });
    expect(JSON.stringify(await overview(api))).not.toContain(GOOD);
    expect(saved()).not.toContain(GOOD);
    await api.call('DELETE', `/v1/connectors/${name}`);
    expect((await overview(api)).connectors).toEqual([]);
  });

  it('reports the sign-in of every tool, and never its token', async ({ expect }) => {
    const { api, clis } = await start({ clis: fakeClis(['gh', 'vercel']) });
    clis.set('vercel', { signedIn: false });
    const inspect = (program: string) => api.call('GET', `/v1/connectors/cli/${program}`);
    expect(await inspect('gh')).toEqual({ login: { state: 'ready', account: 'mock-octocat' } });
    expect(await inspect('vercel')).toEqual({ login: { state: 'signed_out', error: expect.stringContaining('vercel login') } });
    expect(await inspect('tailscale')).toEqual({ login: { state: 'missing' } });
    await expect(inspect('curl')).rejects.toThrow('connectors do not use this program');
    clis.set('gh', { signedIn: true, broken: 'the disk is full' });
    clis.set('vercel', { signedIn: true, broken: 'Error: Not authorized (403)' });
    expect(await inspect('gh')).toEqual({ login: { state: 'failed', error: 'gh failed: the disk is full' } });
    expect(await inspect('vercel')).toEqual({ login: { state: 'failed', error: 'vercel failed: Error: Not authorized (403)' } });
  });

  it('hides a token that a failing tool prints', async ({ expect }) => {
    const { api, clis } = await start();
    clis.set('gh', { signedIn: true, broken: `cannot use ${LEAKED} here`, printed: LEAKED });
    expect(await api.call('GET', '/v1/connectors/cli/gh')).toEqual({ login: { state: 'failed', error: 'gh failed: cannot use [hidden] here' } });
    clis.set('gh', { signedIn: true, broken: ' ', printed: 'short-token' });
    expect(await change(api, 'POST', '', { preset: 'github', cli: true })).toMatchObject({ status: 'error', error: 'gh failed: it gave no reason' });
  });

  it('asks for a sign-in when GitHub refuses the token of gh', async ({ expect }) => {
    const { api, mcp } = await start();
    mcp.wanted = { header: 'Authorization', value: 'Bearer something-else' };
    expect(await change(api, 'POST', '', { preset: 'github', cli: true })).toMatchObject({ status: 'needs_sign_in', error: expect.stringContaining('GitHub refused the sign-in of gh') });
  });

  it('is refused for a preset that has no tool, and from the custom form', async ({ expect }) => {
    const { api } = await start();
    await expect(change(api, 'POST', '', { preset: 'google-workspace', cli: true })).rejects.toThrow('cannot use the sign-in of a command-line tool');
    await expect(change(api, 'POST', '', { name: 'mine', server: { type: 'http', url: 'https://example.com/mcp', auth: { type: 'cli', program: 'gh' } } })).rejects.toThrow('400');
    await expect(change(api, 'POST', '', { name: 'mine', server: { type: 'service', service: 'vercel', url: 'https://example.com', auth: { type: 'cli' } } })).rejects.toThrow('400');
  });
});

describe.concurrent('Google Workspace', () => {
  const values = { service: 'gmail', clientId: 'mock-client', clientSecret: GOOGLE_SECRET };

  it('connects after the sign-in, asks again when Google ends it, and leaves nothing behind', async ({ expect }) => {
    const { api, mcp, saved } = await start({ mcp: { wanted: 'oauth', client: { id: 'mock-client', secret: GOOGLE_SECRET } } });
    expect(await change(api, 'POST', '', { preset: 'google-workspace', values })).toMatchObject({ name: 'google-gmail', status: 'needs_sign_in' });
    expect(await signIn(api, 'google-gmail')).toMatchObject({ status: 'connected', error: null, toolCount: 3 });

    mcp.expireAccessToken();
    expect(await reconnect(api, 'google-gmail')).toMatchObject({ status: 'connected' });
    expect(mcp.refreshes).toBe(1);

    mcp.expireAccessToken();
    mcp.refresh = 'refused';
    expect(await reconnect(api, 'google-gmail')).toMatchObject({ status: 'needs_sign_in' });
    expect(await signIn(api, 'google-gmail')).toMatchObject({ status: 'connected' });

    const issued = mcp.issued.filter((secret) => saved().includes(secret));
    expect(issued.length).toBeGreaterThan(0);
    expect(JSON.stringify(await overview(api))).not.toContain(GOOGLE_SECRET);
    await api.call('DELETE', '/v1/connectors/google-gmail');
    for (const secret of [GOOGLE_SECRET, ...issued]) expect(saved()).not.toContain(secret);
  });

  it('shows why a sign-in failed when the client secret is wrong', async ({ expect }) => {
    const { api } = await start({ mcp: { wanted: 'oauth', client: { id: 'mock-client', secret: 'another-secret' } } });
    await change(api, 'POST', '', { preset: 'google-workspace', values });
    const view = await signIn(api, 'google-gmail');
    expect(view.status).toBe('needs_sign_in');
    expect(view.login?.error).toBeTruthy();
    expect(view.login?.error).not.toContain(GOOGLE_SECRET);
  });
});

describe.concurrent('the tools of a service', () => {
  it('read Vercel, and give only the fields that they name', async ({ expect }) => {
    const { api, service } = await start();
    const { tools } = await change(api, 'POST', '', { preset: 'vercel', values: { token: GOOD } });
    expect(tools?.every(({ readOnly }) => readOnly)).toBe(true);
    expect(await answerOf(api, 'mcp__vercel__list_projects', { teamId: 'team_1', search: 'a&b' })).toEqual({ status: 'ok', output: expect.not.stringContaining('left-out') });
    expect(service.asked.at(-1)).toBe('/v10/projects?teamId=team_1&search=a%26b&limit=20');
    expect(await answerOf(api, 'mcp__vercel__get_build_logs', { id: 'dpl_1' })).toMatchObject({ output: expect.stringMatching(/first.*second/s) });
    const asked = service.asked.length;
    expect(await answerOf(api, 'mcp__vercel__get_deployment', { id: '../../v2/user' })).toMatchObject({ status: 'error' });
    expect(service.asked.slice(asked).filter((path) => path !== '/v2/user?' && path !== '/v2/user')).toEqual([]);
  });

  it('read this computer and its peers from the local Tailscale', async ({ expect }) => {
    const { api } = await start();
    await change(api, 'POST', '', { preset: 'tailscale', cli: true });
    const answer = await answerOf(api, 'mcp__tailscale__list_devices', {});
    expect(answer).toMatchObject({ status: 'ok', output: expect.stringMatching(/laptop.*server/s) });
    expect(answer?.output).not.toContain('left-out');
  });

  it('say what the service answered when it is not the token', async ({ expect }) => {
    const { api, service } = await start();
    service.status = 503;
    expect(await change(api, 'POST', '', { preset: 'tailscale', values: { token: GOOD } })).toMatchObject({ status: 'error', error: 'Tailscale answered 503: the mock is busy' });
    service.status = 200;
    service.body = '{"unknown":true}';
    expect(await reconnect(api, 'tailscale')).toMatchObject({ status: 'error', error: 'Tailscale answered in a form that Orbit does not know' });
  });

  it('never follow a redirect with the token', async ({ expect }) => {
    const { api, service } = await start();
    const other = await MockService.start();
    Object.assign(service, { status: 307, location: `${other.url}/v2/user` });
    expect(await change(api, 'POST', '', { preset: 'vercel', values: { token: GOOD } })).toMatchObject({ status: 'error', error: expect.stringContaining('moved to') });
    expect(other.asked).toEqual([]);
  });
});

describe.concurrent('reconnect', () => {
  it('is refused for a connector that is off or unknown, and a token for one that uses none', async ({ expect }) => {
    const { api } = await start();
    await change(api, 'POST', '', { preset: 'tailscale', cli: true });
    await expect(change(api, 'PATCH', '/tailscale', { token: GOOD })).rejects.toThrow('this connector does not use a token');
    await api.call('PATCH', '/v1/connectors/tailscale', { enabled: false });
    await expect(reconnect(api, 'tailscale')).rejects.toThrow('turned off');
    await expect(reconnect(api, 'nothing')).rejects.toThrow('404');
  });
});
