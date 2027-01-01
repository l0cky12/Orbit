import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { windowsPrivateStorage } from '../src/windows-storage.js';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import type { Connectors } from '../src/mcp/connectors.js';
import { FakeProvider } from '../src/fake.js';
import { missingProgram } from '../src/mcp/tailnet-node.js';
import { call, makeHome, onFileFinished, Session, until, type Home } from './helpers.js';

type View = ReturnType<Connectors['view']>;
type Person = { login: string; tailnet: string };

const PROGRAM = { file: process.execPath, args: [fileURLToPath(new URL('./fake-tailnet.mjs', import.meta.url))] };
const ANN: Person = { login: 'ann@example.com', tailnet: 'ann.ts.net' };
const BO: Person = { login: 'bo@example.com', tailnet: 'bo.ts.net' };

async function start(home = makeHome(), program = PROGRAM, openPage?: (url: string) => Promise<void>) {
  const opened: string[] = [];
  const daemon = await startDaemon(home.path, { provider: new FakeProvider(), tailnet: { program, openPage: openPage ?? ((url) => void opened.push(url)) } });
  onFileFinished(() => daemon.stop().catch(() => {}));
  const api = new ApiClient(daemon.url, daemon.token);
  const request = async (method: string, path: string, body?: unknown) => (await api.call<{ connector: View }>(method, `/v1/connectors${path}`, body)).connector;
  const view = async () => (await api.call<{ connectors: View[] }>('GET', '/v1/connectors')).connectors.find(({ name }) => name === 'tailscale');
  const seen = (what: string, isSeen: (view: View) => boolean) =>
    until(what, async () => {
      const current = await view();
      return current && isSeen(current) && current;
    });
  return { home, daemon, api, opened, request, view, seen };
}
type Started = Awaited<ReturnType<typeof start>>;

const accountsOf = (view: View | undefined) => (view?.server.type === 'tailnet' ? view.server.accounts : []);
const loginsOf = (view: View | undefined) => accountsOf(view).map(({ login }) => login);
const stateFolders = ({ path }: Home) => readdirSync(join(path, 'tailscale'));
const notes = ({ path }: Home): Record<string, unknown>[] => readFileSync(join(path, 'fake-tailnet.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const add = ({ request }: Started) => request('POST', '', { preset: 'tailscale', values: {} });

async function finish({ opened, seen }: Started, person: Person, extra = {}) {
  await fetch(`${opened.at(-1)}?${new URLSearchParams({ ...person, ...extra })}`);
  return seen(`${person.login} to be there`, (view) => view.login === null && view.status !== 'connecting' && loginsOf(view).includes(person.login));
}

async function signIn(started: Started, person: Person, extra = {}) {
  await started.request('POST', '/tailscale/login');
  return finish(started, person, extra);
}

async function signInAgain(started: Started, id: string) {
  await started.request('POST', `/tailscale/accounts/${id}/login`);
  await finish(started, ANN);
  return started.seen('the connector', ({ status }) => status === 'connected');
}

const act = (home: Home, id: string, action: 'approve' | 'expire' | 'crash' | 'offline') =>
  fetch(`http://127.0.0.1:${readFileSync(join(home.path, 'tailscale', id, 'port'), 'utf8')}/${action}`).catch(() => undefined);

async function connected(...people: Person[]) {
  const started = await start();
  await add(started);
  for (const person of people) await signIn(started, person);
  const accounts = accountsOf(await started.view());
  return { ...started, ids: accounts.map(({ id }) => id) };
}

async function answerOf(api: ApiClient, tool: string, input: unknown = {}) {
  const session = await Session.create(api);
  await session.send(call(`mcp__tailscale__${tool}`, input));
  await session.approveAll();
  const { status, output } = (await session.results()).at(-1) ?? {};
  return { status, answer: status === 'ok' ? (JSON.parse(output ?? '') as Record<string, unknown>) : output };
}

describe.concurrent('the first Tailscale account', () => {
  it('connects through one page in the browser, with no key', async ({ expect }) => {
    const started = await start();
    await add(started);
    expect(await started.seen('the empty connector', ({ status }) => status === 'needs_sign_in')).toMatchObject({ server: { type: 'tailnet', accounts: [] }, login: null });
    expect(await started.request('POST', '/tailscale/login')).toMatchObject({ login: { state: 'pending', url: started.opened[0], error: null } });
    expect(started.opened).toHaveLength(1);
    expect(await finish(started, ANN)).toMatchObject({ status: 'connected', error: null, toolCount: 6, server: { accounts: [{ ...ANN, status: 'connected', error: null }] } });
  });

  it('keeps its state where only the owner can read it, and gets no key from the environment', async ({ expect }) => {
    const { home, ids } = await connected(ANN);
    expect(stateFolders(home)).toEqual(ids);
    const state = join(home.path, 'tailscale', ids[0] ?? '');
    if (process.platform === 'win32') expect(() => windowsPrivateStorage([state], { action: 'check' })).not.toThrow();
    else expect(statSync(state).mode & 0o777).toBe(0o700);
    const [{ args, env } = {}] = notes(home);
    expect(args).toEqual(['--dir', join(home.path, 'tailscale', ids[0] ?? ''), '--hostname', expect.stringMatching(/^orbit-[a-z0-9-]*[a-z0-9]$/)]);
    expect((env as string[]).filter((name) => name.startsWith('TS_'))).toEqual([]);
  });

  it('reports a browser launch failure instead of announcing an open sign-in page', async ({ expect }) => {
    const started = await start(makeHome(), PROGRAM, async () => {
      throw new Error('No browser is available');
    });
    await add(started);
    await expect(started.request('POST', '/tailscale/login')).rejects.toThrow('No browser is available');
    expect(await started.view()).toMatchObject({ login: { state: 'failed', error: 'No browser is available' } });
  });

  it('leaves nothing behind when the person cancels', async ({ expect }) => {
    const started = await start();
    await add(started);
    await started.request('POST', '/tailscale/login');
    expect(stateFolders(started.home)).toHaveLength(1);
    expect(await started.request('POST', '/tailscale/login/cancel')).toMatchObject({ login: null, server: { accounts: [] } });
    await until('the state to go', () => stateFolders(started.home).length === 0);
    expect(notes(started.home).filter((note) => 'loggedOut' in note)).toEqual([]);
  });

  it('opens no page for a sign-in whose cancel came first', async ({ expect }) => {
    const started = await start();
    await add(started);
    expect(await started.request('POST', '/tailscale/login/cancel', { attempt: 'late' })).toMatchObject({ login: null });
    await expect(started.request('POST', '/tailscale/login', { attempt: 'late' })).rejects.toThrow('cancelled');
    expect(started.opened).toEqual([]);
    expect(await started.view()).toMatchObject({ login: null, server: { accounts: [] } });

    await started.request('POST', '/tailscale/login', { attempt: 'next' });
    expect(await started.request('POST', '/tailscale/login', { attempt: 'next' })).toMatchObject({ login: { state: 'pending', url: started.opened[0] } });
    expect(await started.request('POST', '/tailscale/login/cancel', { attempt: 'late' })).toMatchObject({ login: { state: 'pending', attempt: 'next' } });
    expect(await started.request('POST', '/tailscale/login/cancel', { attempt: 'next' })).toMatchObject({ login: null });
    await expect(started.request('POST', '/tailscale/login', { attempt: 'next' })).rejects.toThrow('cancelled');
    expect(started.opened).toHaveLength(1);
  });

  it('says what to do when the sidecar is not built', async ({ expect }) => {
    const started = await start(makeHome(), { file: '/nowhere/orbit-tailnet', args: [] });
    await add(started);
    await expect(started.request('POST', '/tailscale/login')).rejects.toThrow('npm run build:tailnet');
    expect(await started.view()).toMatchObject({ login: { state: 'failed', url: null, error: expect.stringContaining('npm run build:tailnet') } });
  });

  it('tells someone who did not build Skydocked to update it', ({ expect }) => {
    expect(missingProgram(false)).toContain('update Skydocked on the computer or server');
    expect(missingProgram(false)).not.toContain('npm');
  });

  it('fails without a crash when its state has no place on the disk', async ({ expect }) => {
    const home = makeHome();
    writeFileSync(join(home.path, 'tailscale'), '');
    const started = await start(home);
    await add(started);
    await expect(started.request('POST', '/tailscale/login')).rejects.toThrow('the sign-in could not start');
    expect(await started.view()).toMatchObject({ login: { state: 'failed' } });
  });

  it('signs the device out again when the account cannot be saved', async ({ expect }) => {
    const started = await start();
    await add(started);
    await started.request('POST', '/tailscale/login');
    const draft = join(started.home.path, 'secrets.json.new');
    mkdirSync(draft);
    await fetch(`${started.opened.at(-1)}?${new URLSearchParams(ANN)}`);
    expect(await started.seen('the failure', ({ login }) => login?.state === 'failed')).toMatchObject({ server: { accounts: [] } });
    await until('the state to go', () => stateFolders(started.home).length === 0);
    expect(notes(started.home)).toContainEqual({ loggedOut: ANN.login });
  });

  it('waits for an admin when the tailnet approves each device', async ({ expect }) => {
    const started = await start();
    await add(started);
    const waiting = await signIn(started, ANN, { approval: '1' });
    expect(waiting).toMatchObject({ status: 'error', error: expect.stringContaining('an admin of ann.ts.net must approve this device'), server: { accounts: [{ status: 'needs_approval' }] } });
    await act(started.home, accountsOf(waiting)[0]?.id ?? '', 'approve');
    expect(await started.seen('the approval', ({ status }) => status === 'connected')).toMatchObject({ server: { accounts: [{ status: 'connected' }] } });
  });
});

describe.concurrent('more Tailscale accounts', () => {
  it('connect next to the first one, and any of them can be the default', async ({ expect }) => {
    const { api, request, view, ids } = await connected(ANN, BO);
    expect(loginsOf(await view())).toEqual([ANN.login, BO.login]);
    expect(await answerOf(api, 'ping', { host: 'server' })).toMatchObject({ answer: { tailnet: ANN.tailnet } });
    expect(loginsOf(await request('PATCH', '/tailscale', { defaultAccount: ids[1] }))).toEqual([BO.login, ANN.login]);
    expect(await answerOf(api, 'ping', { host: 'server' })).toMatchObject({ answer: { tailnet: BO.tailnet } });
    expect(await answerOf(api, 'ping', { host: 'server', tailnet: ANN.login })).toMatchObject({ answer: { tailnet: ANN.tailnet } });
    await expect(request('PATCH', '/tailscale', { defaultAccount: '0000000000000000' })).rejects.toThrow('404');
  });

  it('refuse one that is already there, and keep the first', async ({ expect }) => {
    const started = await connected(ANN);
    await started.request('POST', '/tailscale/login');
    await fetch(`${started.opened.at(-1)}?${new URLSearchParams(ANN)}`);
    expect(await started.seen('the refusal', ({ login }) => login?.state === 'failed')).toMatchObject({ status: 'connected', login: { error: 'ann@example.com is already connected' }, server: { accounts: [{ id: started.ids[0] }] } });
    await until('the second device to go', () => stateFolders(started.home).length === 1);
  });

  it('sign out of the tailnet and lose their state when they are removed', async ({ expect }) => {
    const { home, request, seen, ids } = await connected(ANN, BO);
    expect(loginsOf(await request('DELETE', `/tailscale/accounts/${ids[0]}`))).toEqual([BO.login]);
    await until('the state to go', () => !existsSync(join(home.path, 'tailscale', ids[0] ?? '')));
    expect(notes(home)).toContainEqual({ loggedOut: ANN.login });
    await seen('the other account to stay', ({ status }) => status === 'connected');
    await expect(request('DELETE', `/tailscale/accounts/${ids[0]}`)).rejects.toThrow('404');

    await request('DELETE', `/tailscale/accounts/${ids[1]}`);
    expect(await seen('the last one to go', ({ status }) => status === 'needs_sign_in')).toMatchObject({ server: { accounts: [] } });
  });

  it('sign out of the tailnet when they are removed after their sign-in expired', async ({ expect }) => {
    const { home, request, seen, ids } = await connected(ANN);
    await act(home, ids[0] ?? '', 'expire');
    await seen('the sign-out', ({ status }) => status === 'needs_sign_in');
    await request('DELETE', `/tailscale/accounts/${ids[0]}`);
    await until('the state to go', () => stateFolders(home).length === 0);
    expect(notes(home)).toContainEqual({ loggedOut: ANN.login });
  });

  it('keep the state of a removed one that could not sign out, and sign it out at the next start', async ({ expect }) => {
    const first = await connected(ANN);
    await act(first.home, first.ids[0] ?? '', 'offline');
    await first.request('DELETE', `/tailscale/accounts/${first.ids[0]}`);
    await first.daemon.stop();
    expect(stateFolders(first.home)).toEqual(first.ids);
    expect(notes(first.home).filter((note) => 'loggedOut' in note)).toEqual([]);

    const second = await start(first.home);
    await until('the state to go', () => stateFolders(first.home).length === 0);
    expect(notes(first.home)).toContainEqual({ loggedOut: ANN.login });
    expect(accountsOf(await second.view())).toEqual([]);
  });

  it('keep the default when another part of the same change is refused', async ({ expect }) => {
    const { request, view, ids } = await connected(ANN, BO);
    await expect(request('PATCH', '/tailscale', { defaultAccount: ids[1], safe: { set_default: true } })).rejects.toThrow('read-only');
    await expect(request('PATCH', '/tailscale', { defaultAccount: ids[1], token: 'not-used' })).rejects.toThrow('does not use a token');
    expect(loginsOf(await view())).toEqual([ANN.login, BO.login]);
  });

  it('all go with the connector', async ({ expect }) => {
    const { home, api, view } = await connected(ANN, BO);
    await api.call('DELETE', '/v1/connectors/tailscale');
    expect(await view()).toBeUndefined();
    await until('the state to go', () => stateFolders(home).length === 0);
    expect(notes(home).filter((note) => 'loggedOut' in note)).toHaveLength(2);
  });
});

describe.concurrent('a Tailscale account that is connected', () => {
  it('is still there after a restart, and what no account owns is gone', async ({ expect }) => {
    const first = await connected(ANN, BO);
    await first.daemon.stop();
    mkdirSync(join(first.home.path, 'tailscale', 'feedfacefeedface'));
    const second = await start(first.home);
    expect(await second.seen('the restart', ({ status }) => status === 'connected')).toMatchObject({ server: { accounts: [ANN, BO] } });
    expect(second.opened).toEqual([]);
    await until('the unknown state to go', () => stateFolders(first.home).length === 2);
    expect(stateFolders(first.home).sort()).toEqual([...first.ids].sort());
  });

  it('signs in again on a new page when Tailscale signed it out', async ({ expect }) => {
    const started = await connected(ANN);
    const id = started.ids[0] ?? '';
    await act(started.home, id, 'expire');
    expect(await started.seen('the sign-out', ({ status }) => status === 'needs_sign_in')).toMatchObject({ error: expect.stringContaining('ann@example.com is signed out'), server: { accounts: [{ status: 'needs_sign_in' }] } });
    expect(await started.request('POST', `/tailscale/accounts/${id}/login`)).toMatchObject({ login: { state: 'pending' }, server: { accounts: [{ status: 'signing_in' }] } });
    expect(new Set(started.opened).size).toBe(2);
    expect(await finish(started, ANN)).toMatchObject({ server: { accounts: [{ id, ...ANN }] } });
    await started.seen('the connector', ({ status }) => status === 'connected');
  });

  it('stays signed out when the person cancels, even if they finish the page later', async ({ expect }) => {
    const started = await connected(ANN);
    const id = started.ids[0] ?? '';
    await act(started.home, id, 'expire');
    await started.seen('the sign-out', ({ status }) => status === 'needs_sign_in');
    await started.request('POST', `/tailscale/accounts/${id}/login`);
    const page = `${started.opened.at(-1)}?${new URLSearchParams(ANN)}`;
    await started.request('POST', '/tailscale/login/cancel');
    await expect(fetch(page)).rejects.toThrow('fetch failed');
    expect(await started.seen('the device to start again', ({ server }) => server.type === 'tailnet' && server.accounts[0]?.status === 'needs_sign_in')).toMatchObject({ login: null, server: { accounts: [{ id }] } });
    expect(await signInAgain(started, id)).toMatchObject({ server: { accounts: [{ id, ...ANN }] } });
  });

  it('starts again after its device crashed', async ({ expect }) => {
    const { home, api, ids } = await connected(ANN);
    await act(home, ids[0] ?? '', 'crash');
    await until('the answer of a new device', async () => (await answerOf(api, 'ping', { host: 'server' })).status === 'ok');
    expect(notes(home).filter((note) => 'args' in note)).toHaveLength(2);
  });

  it('stops when the connector is off', async ({ expect }) => {
    const { request, seen } = await connected(ANN);
    expect(await request('PATCH', '/tailscale', { enabled: false })).toMatchObject({ status: 'disabled', server: { accounts: [{ ...ANN, status: 'off' }] } });
    await expect(request('POST', '/tailscale/login')).rejects.toThrow('409');
    await request('PATCH', '/tailscale', { enabled: true });
    await seen('the account again', ({ status }) => status === 'connected');
  });
});

describe.concurrent('the Tailscale tools', () => {
  it('answer from the device of Skydocked, and give only the fields that they name', async ({ expect }) => {
    const { api, view } = await connected(ANN);
    expect((await view())?.tools?.map(({ name, readOnly }) => [name, readOnly])).toEqual([
      ['status', true],
      ['check_host', true],
      ['dns_query', true],
      ['ping', true],
      ['add_tailnet', false],
      ['set_default', false],
    ]);
    const status = await answerOf(api, 'status');
    expect(status).toMatchObject({ status: 'ok', answer: { tailnet: ANN.tailnet, devices: [{ name: 'server' }], accounts: [{ ...ANN, isDefault: true }] } });
    expect(JSON.stringify(status)).not.toContain('left-out');
    expect(await answerOf(api, 'check_host', { host: 'server', port: 22 })).toMatchObject({ answer: { device: { name: 'server' }, port: 22, reachable: true } });
    expect(await answerOf(api, 'dns_query', { name: 'server.ann.ts.net' })).toMatchObject({ answer: { type: 'A', answers: ['100.64.0.1'] } });
    expect(await answerOf(api, 'ping', { host: 'server', tailnet: 'other.ts.net' })).toMatchObject({ status: 'error', answer: expect.stringContaining('there is no such Tailscale account') });
  });

  it('add an account and switch the default only after an approval', async ({ expect }) => {
    const started = await connected(ANN);
    const session = await Session.create(started.api);
    await session.send(call('mcp__tailscale__add_tailnet', {}));
    expect(started.opened).toHaveLength(1);
    await session.approveAll();
    await until('the page', () => started.opened.length === 2);
    await finish(started, BO);
    expect(await answerOf(started.api, 'set_default', { tailnet: BO.tailnet })).toMatchObject({ status: 'ok', answer: { accounts: [{ ...BO, isDefault: true }, { ...ANN, isDefault: false }] } });
    expect(loginsOf(await started.view())).toEqual([BO.login, ANN.login]);
  });
});

describe.concurrent('a chat that the user stops', () => {
  it('opens no sign-in page afterwards', async ({ expect }) => {
    const { api, home, opened, view, seen } = await connected(ANN);
    const hold = join(home.path, 'hold-page');
    writeFileSync(hold, '');
    const session = await Session.create(api);
    const [waiting] = (await session.send(call('mcp__tailscale__add_tailnet', {}))).approvals;
    await session.decide(waiting?.callId ?? '', 'approve');
    await seen('the sign-in', ({ login }) => login?.state === 'pending');
    await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
    await session.settled();
    await until('the new device to go', () => stateFolders(home).length === 1);
    rmSync(hold);
    expect(await view()).toMatchObject({ login: null, server: { accounts: [ANN] } });
    expect(opened).toHaveLength(1);
  });
});

describe.concurrent('a server of your own that is called tailscale', () => {
  it('stays until the user removes it', async ({ expect }) => {
    const started = await start();
    const server = { type: 'stdio', command: process.execPath, args: ['--version'], env: {}, secretEnv: {} };
    await started.request('POST', '', { name: 'tailscale', server });
    await expect(add(started)).rejects.toThrow('remove it first');
    expect(await started.view()).toMatchObject({ server: { type: 'stdio' } });
  });
});

describe.concurrent('the default tailnet', () => {
  it('stays while another chat has a call that waits for an approval', async ({ expect }) => {
    const { api, request, view, ids } = await connected(ANN, BO);
    const waiting = await Session.create(api);
    await waiting.send(call('mcp__tailscale__add_tailnet', {}));
    expect(await answerOf(api, 'set_default', { tailnet: BO.tailnet })).toMatchObject({ status: 'error', answer: expect.stringContaining('open call to tailscale') });
    await expect(request('POST', `/tailscale/accounts/${ids[0]}/login`)).rejects.toThrow('open call to tailscale');
    expect(loginsOf(await view())).toEqual([ANN.login, BO.login]);
    await waiting.decideNext('deny');
    expect(await answerOf(api, 'set_default', { tailnet: BO.tailnet })).toMatchObject({ status: 'ok' });
  });
});

describe.concurrent('a Tailscale connector from an earlier version', () => {
  it.for([
    ['an API key', { type: 'token', token: 'tskey-api-mock-0123456789' }],
    ['the command-line tool', { type: 'cli' }],
  ])('that used %s asks for a sign-in, and its key leaves the disk', async ([, auth], { expect }) => {
    const home = makeHome();
    const secrets = join(home.path, 'secrets.json');
    const server = { type: 'service', service: 'tailscale', url: 'https://api.tailscale.com/api/v2', auth };
    writeFileSync(secrets, JSON.stringify({ 'mcp-connectors': { tailscale: { preset: 'tailscale', enabled: true, safeTools: ['list_devices'], server } } }));
    const { seen } = await start(home);
    expect(await seen('the connector', ({ status }) => status === 'needs_sign_in')).toMatchObject({ server: { type: 'tailnet', accounts: [] } });
    expect(readFileSync(secrets, 'utf8')).not.toContain('tskey-api');
  });
});
