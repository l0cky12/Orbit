import { CompactEncrypt } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';
import { GITHUB_URL } from '../src/mcp/presets.js';
import { makeHome, startInProcess, until } from './helpers.js';
import { MockHttpMcp } from './mock-http-mcp.js';

const broker = 'https://oauth.example.com';
const app = 'skydocked-example';
const installation = { id: 123, app_slug: app, account: { login: 'work', type: 'Organization' }, repository_selection: 'selected', suspended_at: null as string | null };
const token = { token_type: 'bearer', access_token: 'ghu_test_for_skydocked', refresh_token: 'ghr_test_for_skydocked', expires_in: 28800 };
const path = '/v1/connectors/github/login';
type View = { login: { url: string } | null; status: string; server: { auth: { account?: string } } };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  vi.stubEnv('SKYDOCKED_GITHUB_BROKER', broker);
  vi.stubEnv('SKYDOCKED_GITHUB_APP_SLUG', app);
  const home = makeHome();
  const { api, daemon } = await startInProcess(home);
  const mock = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: 'Bearer ' + token.access_token } });
  const send = fetch;
  const state = { installations: [installation], refreshes: 0, refusals: 0, user: 'octocat', reads: 0, renewal: Promise.resolve() };
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin === 'https://api.github.com') {
      state.reads++;
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + token.access_token);
      if (state.refusals > 0) {
        state.refusals--;
        return new Response(null, { status: 401 });
      }
      if (url.pathname === '/user') return Response.json({ login: state.user });
      if (url.pathname === '/user/installations') return Response.json({ total_count: state.installations.length, installations: state.installations });
    }
    if (url.href === GITHUB_URL) return send(mock.url, init);
    if (url.href === broker + '/oauth/github/refresh') {
      state.refreshes++;
      await state.renewal;
      expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: token.refresh_token });
      return Response.json(token);
    }
    if (url.origin === daemon.url) return send(input, init);
    throw new Error('Unexpected destination ' + url.pathname);
  });
  await api.call('POST', '/v1/connectors', { preset: 'github', values: {} });
  const view = async () => (await api.call<{ connectors: View[] }>('GET', '/v1/connectors')).connectors[0]!;
  async function start(grant = token) {
    const { connector } = await api.call<{ connector: View }>('POST', path, {});
    const url = new URL(connector.login!.url);
    expect(url.origin + url.pathname).toBe(broker + '/oauth/github/start');
    const key = await crypto.subtle.importKey('raw', Buffer.from(url.searchParams.get('app_key')!, 'base64url'), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const tokens = await new CompactEncrypt(Buffer.from(JSON.stringify({ provider: 'github', token: grant })))
      .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
      .encrypt(key);
    const back = new URL(url.searchParams.get('return_to')!);
    expect(back.href).toBe(daemon.url + '/oauth/callback');
    back.search = new URLSearchParams({ provider: 'github', state: url.searchParams.get('app_state')!, tokens }).toString();
    return () => send(back, { redirect: 'manual' });
  }
  async function connect() {
    const finish = await start();
    expect((await finish()).status).toBe(200);
    await until('GitHub tools', async () => (await view()).status === 'connected');
  }
  return { api, state, view, start, mock, connect, home, daemon };
}

it('opens installation for a new user and connects only after GitHub confirms repository access', async () => {
  const { state, view, start, mock } = await setup();
  state.installations = [];
  const finish = await start();
  const redirect = await finish();
  expect(redirect.headers.get('location')).toBe('https://github.com/apps/skydocked-example/installations/new');
  expect(mock.lists).toBe(0);
  expect((await view()).login).toMatchObject({ state: 'pending' });
  state.installations = [installation];
  await until('GitHub tools', async () => (await view()).status === 'connected');
  const connected = await view();
  expect(connected.server.auth).toMatchObject({ account: 'octocat', installations: [{ owner: 'work', selection: 'selected' }] });
  expect(JSON.stringify(connected)).not.toMatch(/ghu_|ghr_/);
  expect((await finish()).status).toBe(400);
});

it('keeps the existing account through cancellation and rejects an OAuth App grant', async () => {
  const { api, start, view, connect } = await setup();
  await connect();
  const cancelled = await start();
  await api.call('POST', path + '/cancel', {});
  expect((await cancelled()).status).toBe(400);
  const wrong = await start({ ...token, access_token: 'gho_wrong_kind' });
  expect((await wrong()).status).toBe(400);
  expect((await view()).server.auth.account).toBe('octocat');
});

it('renews an expiring grant through the broker and updates the repository mode on check', async () => {
  const { api, start, state, view } = await setup();
  const finish = await start({ ...token, expires_in: 1 });
  expect((await finish()).status).toBe(200);
  await until('GitHub tools', async () => (await view()).status === 'connected');
  state.installations = [{ ...installation, repository_selection: 'all' }];
  await new Promise((resolve) => setTimeout(resolve, 550));
  await api.call('POST', '/v1/connectors/github/check', {});
  expect(state.refreshes).toBe(1);
  expect((await view()).server.auth).toMatchObject({ installations: [{ selection: 'all' }] });
});

it('drops a suspended installation on check', async () => {
  const { api, connect, state, view } = await setup();
  await connect();
  state.installations = [{ ...installation, suspended_at: new Date().toISOString() }];
  await api.call('POST', '/v1/connectors/github/check', {});
  await until('needs sign-in', async () => (await view()).status === 'needs_sign_in');
  expect((await view()).server.auth).toMatchObject({ signedIn: false });
});

it.for([1, 2])('retries once after a refused access token (%i refusals)', async (refusals) => {
  const { api, connect, state, view } = await setup();
  await connect();
  state.refusals = refusals;
  await api.call('POST', '/v1/connectors/github/check', {});
  expect(state.refreshes).toBe(1);
  const status = refusals === 1 ? 'connected' : 'needs_sign_in';
  await until(status, async () => (await view()).status === status);
  expect((await view()).server.auth).toMatchObject({ signedIn: refusals === 1 });
});

it('keeps the grant if the broker configuration changes and never sends it to a new origin', async () => {
  const { api, connect, state, view } = await setup();
  await connect();
  state.refusals = 1;
  vi.stubEnv('SKYDOCKED_GITHUB_BROKER', 'https://another.example.com');
  await api.call('POST', '/v1/connectors/github/check', {});
  expect(state.refreshes).toBe(0);
  expect((await view()).server.auth).toMatchObject({ signedIn: true });
  expect((await view()).status).toBe('error');
});

it('replaces the previous user and all installation metadata on account switch', async () => {
  const { connect, state, view } = await setup();
  await connect();
  state.user = 'new-owner';
  state.installations = [{ ...installation, id: 444, account: { login: state.user, type: 'User' }, repository_selection: 'all' }];
  await connect();
  expect((await view()).server.auth).toMatchObject({ account: state.user, installations: [{ owner: state.user, selection: 'all', organization: false }] });
});

it('does not send an installation check after disconnect during refresh', async () => {
  const { api, start, state, view } = await setup();
  const finish = await start({ ...token, expires_in: 1 });
  expect((await finish()).status).toBe(200);
  await until('GitHub tools', async () => (await view()).status === 'connected');
  let resume: () => void = () => {};
  state.renewal = new Promise<void>((resolve) => (resume = resolve));
  await new Promise((done) => setTimeout(done, 550));
  const reads = state.reads;
  const checking = api.call('POST', '/v1/connectors/github/check', {}).catch(() => null);
  await until('renewal starts', () => state.refreshes > 0);
  await api.call('DELETE', '/v1/connectors/github');
  resume();
  await checking;
  expect(state.reads).toBe(reads);
  expect(await view()).toBeUndefined();
});

it('restores GitHub App access and tools from the saved grant after a daemon restart', async () => {
  const { connect, home, daemon } = await setup();
  await connect();
  await daemon.stop();
  const { api } = await startInProcess(home);
  const connector = await until('restored GitHub', async () => {
    const { connectors } = await api.call<{ connectors: View[] }>('GET', '/v1/connectors');
    return connectors[0]?.status === 'connected' && connectors[0];
  });
  expect(connector.server.auth).toMatchObject({ account: 'octocat', installations: [{ owner: 'work', selection: 'selected' }] });
});
