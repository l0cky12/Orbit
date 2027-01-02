import { ordinary } from './review-fixture.js';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, onTestFinished, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { FakeProvider } from '../src/fake.js';
import type { Provider } from '../src/provider.js';
import { GoogleAccounts } from '../src/google/accounts.js';
import type { GoogleApps } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME, GoogleOAuth } from '../src/google/oauth.js';
import { scopesOf, ServiceId } from '../src/google/services.js';
import { EncryptedFileKeychain, type Keychain } from '../src/keychain.js';
import { Secrets } from '../src/secrets.js';
import { call, runEverything, expectPrivateFile, everythingServer, makeHome, onFileFinished, Session, type Home } from './helpers.js';
import { ANA, BO, CLIENT, MockGoogle } from './mock-google.js';

type Overview = ReturnType<GoogleApps['overview']>;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CREDENTIALS = { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret };

async function boot(home: Home, google: MockGoogle, vault: Keychain = new EncryptedFileKeychain(home.path), verdict?: string) {
  const provider = new FakeProvider();
  const reviewed: Provider = { complete: async (request, signal) => {
    const reply = await provider.complete(request, signal);
    return verdict === undefined || request.allowTools ? reply : { ...reply, content: [{ type: 'text', text: verdict }] };
  } };
  const daemon = await startDaemon(home.path, { provider: reviewed, google: { urls: google.urls }, openVault: async () => vault });
  onFileFinished(() => daemon.stop().catch(() => {}));
  return { daemon, provider, api: new ApiClient(daemon.url, daemon.token) };
}

async function start(config: Record<string, unknown> = {}, verdict?: string) {
  const google = await MockGoogle.start();
  const home = makeHome(config, CREDENTIALS);
  const vault = new EncryptedFileKeychain(home.path);
  return { google, home, vault, ...(await boot(home, google, vault, verdict)) };
}

const overview = (api: ApiClient) => api.call<Overview>('GET', '/v1/google');
const startLogin = async (api: ApiClient, service: ServiceId, account?: string) =>
  (await api.call<Overview>('POST', '/v1/google/login', { service, ...(account !== undefined && { account }) })).login?.url ?? '';

async function connect(api: ApiClient, service: ServiceId, account?: string): Promise<Overview> {
  await fetch(await startLogin(api, service, account));
  return overview(api);
}

async function connectEvery(api: ApiClient, account?: string): Promise<Overview> {
  for (const service of ServiceId.options) await connect(api, service, account);
  return overview(api);
}

const accountsOf = ({ services }: Overview, service: ServiceId) => services.find(({ id }) => id === service)?.accounts ?? [];
const emailsOf = (view: Overview, service: ServiceId) => accountsOf(view, service).map(({ email }) => email);
const covers = (scopes: string[] = [], ...services: ServiceId[]) => scopesOf(services).every((scope) => scopes.includes(scope));

describe('signing in to Google', () => {
  it('uses PKCE and a loopback address, and asks for consent only for the first account', async ({ expect }) => {
    const { api, daemon, google } = await start();
    const page = new URL(await startLogin(api, 'gmail'));
    const asked = page.searchParams;
    expect(Object.fromEntries(asked)).toMatchObject({
      client_id: CLIENT.id,
      redirect_uri: `${daemon.url}/callback`,
      response_type: 'code',
      code_challenge_method: 'S256',
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'select_account consent',
    });
    expect(asked.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(asked.get('code_challenge')).toHaveLength(createHash('sha256').digest('base64url').length);
    expect(page.href).not.toContain(CLIENT.secret);

    expect((await fetch(page)).status).toBe(200);
    expect(await overview(api)).toMatchObject({ configured: true, login: null });
    expect(emailsOf(await overview(api), 'gmail')).toEqual([ANA.email]);

    google.mergesScopes = true;
    await connect(api, 'calendar', ANA.sub);
    const calendar = google.authorizations.at(-1);
    const requested = calendar?.get('scope')?.split(' ');
    expect(covers(requested, 'calendar')).toBe(true);
    expect(covers(requested, 'gmail')).toBe(false);
    expect(calendar?.get('login_hint')).toBe(ANA.email);
    expect(google.authorizations.at(-1)?.has('prompt')).toBe(false);
  });

  it('visits Google once for each app that names the connected account', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.mergesScopes = true;
    const view = await connectEvery(api, ANA.sub);
    for (const { id } of view.services) expect(emailsOf(view, id)).toEqual([ANA.email]);
    const [, ...later] = google.authorizations;
    expect(later).toHaveLength(ServiceId.options.length);
    expect(later.filter((query) => query.has('prompt'))).toEqual([]);
  });

  it('refuses a callback with a wrong state, and a second use of the right one', async ({ expect }) => {
    const { api, daemon } = await start();
    const page = await startLogin(api, 'gmail');
    expect((await fetch(`${daemon.url}/callback?code=stolen&state=guess`)).status).toBe(400);
    const back = (await fetch(page, { redirect: 'manual' })).headers.get('location') ?? '';
    expect((await fetch(back)).status).toBe(200);
    expect((await fetch(back)).status).toBe(400);
    expect(emailsOf(await overview(api), 'gmail')).toEqual([ANA.email]);
  });

  it('refuses a code that was made for another verifier', async ({ expect }) => {
    const { api } = await start();
    const page = new URL(await startLogin(api, 'gmail'));
    page.searchParams.set('code_challenge', createHash('sha256').update('another verifier').digest('base64url'));
    expect((await fetch(page)).status).toBe(400);
    expect((await overview(api)).login).toMatchObject({ state: 'failed', url: null });
    expect(emailsOf(await overview(api), 'gmail')).toEqual([]);
  });

  it('says what to do when the user leaves a box unticked', async ({ expect }) => {
    const { api, google } = await start();
    google.unticked = ['gmail.compose'];
    const { login } = await connect(api, 'gmail');
    expect(login).toMatchObject({ state: 'failed', error: expect.stringContaining('leave every box ticked') });
    expect(google.authorizations).toHaveLength(1);
  });

  it('forgets a sign-in that the user cancels, and says so when Google refuses one', async ({ expect }) => {
    const { api, daemon } = await start();
    const page = await startLogin(api, 'docs');
    expect((await api.call<Overview>('POST', '/v1/google/login/cancel', {})).login).toBeNull();
    expect((await fetch(page)).status).toBe(400);
    const state = new URL(await startLogin(api, 'docs')).searchParams.get('state');
    await fetch(`${daemon.url}/callback?error=admin_policy_enforced&state=${state}`);
    expect((await overview(api)).login).toMatchObject({ state: 'failed', error: 'The administrator of this Google account blocks this access.' });
  });

  it('keeps a pending sign-in when another starts or an earlier cancel arrives late', async ({ expect }) => {
    const { api } = await start();
    const begin = (attempt: string) => api.call<Overview>('POST', '/v1/google/login', { service: 'gmail', attempt });
    const cancel = (attempt: string) => api.call('POST', '/v1/google/login/cancel', { attempt });
    const first = await begin('first');
    await expect(startLogin(api, 'docs')).rejects.toThrow(/Finish or cancel/);
    await cancel('first');
    const second = await begin('second');
    await expect(cancel('first')).rejects.toThrow(/no Google sign-in/);
    expect((await overview(api)).login?.attempt).toBe('second');
    expect((await fetch(first.login?.url ?? '')).status).toBe(400);
    expect((await fetch(second.login?.url ?? '')).status).toBe(200);
    expect(emailsOf(await overview(api), 'gmail')).toEqual([ANA.email]);
  });

  it('expires a sign-in and allows a retry after a late callback', async ({ expect }) => {
    const { api, daemon } = await start();
    const first = await startLogin(api, 'gmail');
    const state = new URL(first).searchParams.get('state');
    const now = Date.now;
    const time = vi.spyOn(Date, 'now').mockImplementation(() => now() + 16 * MINUTE);
    try {
      expect((await overview(api)).login).toMatchObject({ state: 'failed', error: 'The sign-in took too long. Start it again.' });
      expect((await fetch(`${daemon.url}/callback?code=late&state=${state}`)).status).toBe(400);
    } finally {
      time.mockRestore();
    }
    expect(emailsOf(await connect(api, 'gmail'), 'gmail')).toEqual([ANA.email]);
  });

  it('answers an older app that still asks for every service with a client error', async ({ expect }) => {
    const { api } = await start();
    await expect(api.call('POST', '/v1/google/login', { service: 'all' })).rejects.toThrow(/^400: Restart Skydocked, then connect each Google app on its own\.$/);
    expect((await overview(api)).login).toBeNull();
    expect(emailsOf(await connect(api, 'gmail'), 'gmail')).toEqual([ANA.email]);
  });

  it('is off without an OAuth client, and never shows that a client is missing as an account problem', async ({ expect }) => {
    const { api } = await boot(makeHome(), await MockGoogle.start());
    expect(await overview(api)).toMatchObject({ configured: false, login: null });
    await expect(startLogin(api, 'gmail')).rejects.toThrow(/isn't included in this build/);
  });
});

describe('cancelling while Skydocked saves', () => {
  it('says that it is too late, and keeps the account', async ({ expect }) => {
    const { api, vault } = await start();
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const save = vault.set.bind(vault);
    const saving = vi.spyOn(vault, 'set').mockImplementation(async (name, value) => gate.then(() => save(name, value)));
    const page = fetch(await startLogin(api, 'gmail'));
    await vi.waitFor(() => expect(saving).toHaveBeenCalled());
    await expect(api.call('POST', '/v1/google/login/cancel', {})).rejects.toThrow(/is saving it/);
    open();
    expect((await page).status).toBe(200);
    expect(emailsOf(await overview(api), 'gmail')).toEqual([ANA.email]);
  });
});

describe('one refresh token for each account', () => {
  it('rejects a partial grant without adding services or replacing a saved grant', async ({ expect }) => {
    const { api, google, vault } = await start();
    google.unticked = ['calendar.events'];
    const denied = await connect(api, 'calendar');
    expect(denied.login).toMatchObject({ service: 'calendar', state: 'failed', error: expect.stringContaining('leave every box ticked') });
    expect(denied.services.flatMap(({ accounts }) => accounts)).toEqual([]);
    expect(await vault.list()).toEqual([]);

    const before = await connect(api, 'gmail');
    const name = `google-refresh-token:${ANA.sub}`;
    const token = await vault.get(name);
    const partial = await connect(api, 'calendar', ANA.sub);
    expect(partial.login).toMatchObject({ service: 'calendar', account: ANA.sub, state: 'failed' });
    expect(partial.services).toEqual(before.services);
    expect(await vault.get(name)).toBe(token);
    expect(google.revoked).toEqual([]);

    google.unticked = [];
    google.refreshTokens = 'with consent';
    const accepted = await connect(api, 'calendar', ANA.sub);
    expect(accepted.login).toBeNull();
    expect(emailsOf(accepted, 'calendar')).toEqual([ANA.email]);
    expect(await vault.list()).toEqual([name]);
    expect(await vault.get(name)).not.toBe(token);
  });

  it('goes on to a sign-in for every service when Google does not merge the scopes', async ({ expect }) => {
    const { api, google, vault } = await start();
    await connect(api, 'gmail');
    const view = await connect(api, 'calendar');
    expect(google.authorizations).toHaveLength(3);
    const last = google.authorizations.at(-1);
    expect(last?.get('login_hint')).toBe(ANA.email);
    expect(last?.has('prompt')).toBe(false);
    expect(covers(last?.get('scope')?.split(' '), 'gmail', 'calendar')).toBe(true);
    expect([emailsOf(view, 'gmail'), emailsOf(view, 'calendar')]).toEqual([[ANA.email], [ANA.email]]);
    const names = await vault.list();
    expect(names).toEqual([`google-refresh-token:${ANA.sub}`]);
    expect(covers(google.live.get((await vault.get(names[0] ?? '')) ?? '')?.scopes, 'gmail', 'calendar')).toBe(true);
  });

  it('needs one sign-in when Google does merge them', async ({ expect }) => {
    const { api, google, vault } = await start();
    google.mergesScopes = true;
    await connect(api, 'gmail');
    await connect(api, 'sheets');
    expect(google.authorizations).toHaveLength(2);
    expect(await vault.list()).toHaveLength(1);
  });

  it('keeps the saved token when Google sends no new one and the saved one covers both services', async ({ expect }) => {
    const { api, google, vault } = await start();
    const docs = await connect(api, 'docs');
    expect(emailsOf(docs, 'sites')).toEqual([]);
    const saved = await vault.get(`google-refresh-token:${ANA.sub}`);
    google.refreshTokens = 'with consent';
    const view = await connect(api, 'sites');
    expect(emailsOf(view, 'sites')).toEqual([ANA.email]);
    expect(await vault.get(`google-refresh-token:${ANA.sub}`)).toBe(saved);
  });

  it('asks again with consent when Google sends no token for an account that has none saved', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.refreshTokens = 'with consent';
    google.user = BO;
    const view = await connect(api, 'gmail');
    expect(google.authorizations.map((query) => query.get('prompt'))).toEqual(['select_account consent', 'select_account', 'consent']);
    expect(emailsOf(view, 'gmail')).toEqual([ANA.email, BO.email]);
  });

  it('asks for consent when a saved token cannot cover the additional service', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.refreshTokens = 'with consent';
    const view = await connect(api, 'calendar', ANA.sub);
    expect(google.authorizations.at(-1)?.get('prompt')).toBe('consent');
    expect(emailsOf(view, 'calendar')).toEqual([ANA.email]);
    expect(emailsOf(view, 'gmail')).toEqual([ANA.email]);
    expect(emailsOf(view, 'docs')).toEqual([]);
  });

  it('never replaces a wide token with a narrow one', async ({ expect }) => {
    const { api, google, vault } = await start();
    await connect(api, 'gmail');
    const saved = await vault.get(`google-refresh-token:${ANA.sub}`);
    google.unticked = ['gmail.readonly'];
    const view = await connect(api, 'calendar');
    expect(view.login).toMatchObject({ state: 'failed', error: expect.stringContaining('fewer permissions') });
    expect([emailsOf(view, 'gmail'), emailsOf(view, 'calendar')]).toEqual([[ANA.email], []]);
    expect(await vault.get(`google-refresh-token:${ANA.sub}`)).toBe(saved);
  });

  it('keeps tokens out of plain files, answers and secrets that a command can use', async ({ expect }) => {
    const { api, home, vault, google } = await start();
    await connect(api, 'gmail');
    const token = (await vault.get(`google-refresh-token:${ANA.sub}`)) ?? '';
    expect(google.live.has(token)).toBe(true);
    const files = ['google-accounts.json', 'secrets.json', 'keychain/secrets.enc'].map((name) => readFileSync(join(home.path, name), 'utf8'));
    expect(files.join('')).not.toContain(token);
    expectPrivateFile(join(home.path, 'google-accounts.json'));
    const shown = JSON.stringify(await overview(api));
    for (const hidden of [token, CLIENT.secret]) expect(shown).not.toContain(hidden);
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'a.txt', content: `{{secret:${CLIENT_SECRET_NAME}}}` }));
    await session.approveAll();
    expect(home.read('a.txt') ?? '').not.toContain(CLIENT.secret);
  });

  it('keeps the accounts over a restart, and leaves the keychain alone until it needs a token', async ({ expect }) => {
    const { api, google, home, vault, daemon } = await start();
    await connect(api, 'gmail');
    await daemon.stop();
    const reads = vi.spyOn(vault, 'get');
    const again = await boot(home, google, vault);
    expect(emailsOf(await overview(again.api), 'gmail')).toEqual([ANA.email]);
    expect(reads).not.toHaveBeenCalled();
  });
});

describe('several accounts', () => {
  it('keeps the Gmail default across restarts and falls back when only Gmail is removed', async ({ expect }) => {
    const { api, google, daemon, home } = await start();
    const route = '/v1/google/gmail/default';
    await connect(api, 'calendar');
    google.user = BO;
    await connect(api, 'calendar');
    await connect(api, 'gmail');
    await expect(api.call('PUT', route, { account: ANA.sub })).rejects.toThrow(/no such Gmail account/);
    google.user = ANA;
    expect(emailsOf(await connect(api, 'gmail'), 'gmail')).toEqual([BO.email, ANA.email]);
    expect(emailsOf(await api.call<Overview>('PUT', route, { account: ANA.sub }), 'gmail')).toEqual([ANA.email, BO.email]);
    await api.call('PUT', route, { account: BO.sub });
    await daemon.stop();

    const again = await boot(home, google);
    const view = await overview(again.api);
    expect(emailsOf(view, 'gmail')).toEqual([BO.email, ANA.email]);
    expect(emailsOf(view, 'calendar')).toEqual([ANA.email, BO.email]);
    await again.api.call('DELETE', `/v1/google/gmail/accounts/${BO.sub}`);
    expect(emailsOf(await overview(again.api), 'gmail')).toEqual([ANA.email]);
    google.user = BO;
    expect(emailsOf(await connect(again.api, 'gmail'), 'gmail')).toEqual([ANA.email, BO.email]);
  });

  it('persists independent service defaults and forgets a removed choice even if the account reconnects', async ({ expect }) => {
    const { api, google, daemon, home } = await start();
    const route = '/v1/google/calendar/default';
    await connectEvery(api);
    google.user = BO;
    await connect(api, 'gmail');
    await expect(api.call('PUT', route, { account: BO.sub })).rejects.toThrow(/no such Google Calendar account/);
    await expect(api.call('PUT', '/v1/google/all/default', { account: BO.sub })).rejects.toThrow(/no such Google service/);
    await connectEvery(api, BO.sub);
    await api.call('PUT', route, { account: BO.sub });
    await daemon.stop();

    const again = await boot(home, google);
    const view = await overview(again.api);
    for (const { id } of view.services) expect(emailsOf(view, id)).toEqual(id === 'calendar' ? [BO.email, ANA.email] : [ANA.email, BO.email]);
    await again.api.call('DELETE', `/v1/google/calendar/accounts/${BO.sub}`);
    expect(emailsOf(await overview(again.api), 'calendar')).toEqual([ANA.email]);
    expect(google.revoked).toEqual([]);
    expect(emailsOf(await connect(again.api, 'calendar', BO.sub), 'calendar')).toEqual([ANA.email, BO.email]);
  });

  it.for([
    { service: 'gmail', toolName: 'search_messages', input: { query: 'lunch' } },
    { service: 'calendar', toolName: 'list_calendars', input: {} },
  ] as const)('uses the $service default and names it in the approval', async ({ service, toolName, input }, { expect }) => {
    const { api, google, provider } = await start();
    await connect(api, service);
    google.user = BO;
    await connect(api, service);
    await api.call('PUT', `/v1/google/${service}/default`, { account: BO.sub });
    const session = await Session.create(api);
    const tool = `mcp__orbit-${service}__${toolName}`;
    google.answers = { 'GET /gmail/users/me/messages': {}, 'GET /calendar/users/me/calendarList': {} };
    const waiting = await session.send(call(tool, input));
    expect(waiting.approvals).toMatchObject([{ input: { account: BO.email } }]);
    const schema = provider.requests[0]?.tools.find(({ name }) => name === tool)?.inputSchema;
    expect(schema).toMatchObject({ properties: { account: { description: expect.stringContaining(BO.email) } } });
    expect((schema as { required?: string[] }).required ?? []).not.toContain('account');
    await api.call('PUT', `/v1/google/${service}/default`, { account: ANA.sub });
    await session.approveAll();
    expect((await session.results())[0]?.status).toBe('ok');
    expect(google.requests[0]?.email).toBe(BO.email);
  });

  it('persists identity nicknames and asks before a missing or unavailable selection', async ({ expect }) => {
    const { api, daemon, home, google } = await start();
    google.mergesScopes = true;
    await connect(api, 'gmail');
    await connect(api, 'calendar', ANA.sub);
    google.user = BO;
    await connect(api, 'gmail');
    const rename = (api: ApiClient, id: string, nickname: string) =>
      api.call<Overview>('PUT', `/v1/google/accounts/${id}/nickname`, { nickname });
    expect(accountsOf(await overview(api), 'gmail')[0]).toMatchObject({ id: ANA.sub, nickname: 'default' });
    await expect(rename(api, BO.sub, '   ')).rejects.toThrow();
    await rename(api, BO.sub, ' Work ');
    await daemon.stop();

    const again = await boot(home, google);
    const tool = 'mcp__orbit-gmail__search_messages';
    google.answers = { 'GET /gmail/users/me/messages': {} };
    const use = async (account?: string, send = false) => {
      const session = await Session.create(again.api);
      const command = send ? 'mcp__orbit-gmail__send_message' : tool;
      const input = send ? { to: ['recipient@example.com'], subject: 'Lunch', body: 'See you then.' } : { query: 'lunch' };
      const view = await session.send(call(command, { ...input, ...(account !== undefined && { account }) }));
      return { session, view };
    };
    for (const [wanted, email] of [[undefined, ANA.email], ['work', BO.email]] as const) {
      const { session, view } = await use(wanted);
      const review = again.provider.requests.at(-1);
      expect(review?.allowTools).toBe(false);
      const part = review?.messages[0]?.content[0];
      expect(part?.type === 'text' && JSON.parse(part.text)).toMatchObject({ action: { name: tool, input: { account: email } } });
      expect(view.approvals).toMatchObject([{ input: { account: email } }]);
      await session.approveAll();
      await session.results();
      expect(google.requests.at(-1)?.email).toBe(email);
    }

    await expect(rename(again.api, ANA.sub, 'WORK')).rejects.toThrow(/already uses/);
    const renamed = await rename(again.api, ANA.sub, 'personal');
    expect(accountsOf(renamed, 'calendar')).toMatchObject([{ id: ANA.sub, nickname: 'personal' }]);
    const count = google.requests.length;
    for (const wanted of ['missing', 'unknown@example.com']) {
      const { session, view } = await use(wanted, true);
      expect(view.approvals).toEqual([]);
      expect((await session.results())[0]?.output).toContain('Ask the user');
    }
    await again.api.call('DELETE', `/v1/google/gmail/accounts/${ANA.sub}`);
    const { session, view } = await use(ANA.email);
    expect(view.approvals).toEqual([]);
    expect((await session.results())[0]?.output).toContain('unavailable for Gmail');
    expect(google.requests).toHaveLength(count);
  });

  it('lists the accounts of each service on their own, and removes them one by one', async ({ expect }) => {
    const { api, google, vault } = await start();
    await connect(api, 'gmail');
    google.user = BO;
    await connect(api, 'gmail');
    await connect(api, 'calendar');
    let view = await overview(api);
    expect(emailsOf(view, 'gmail')).toEqual([ANA.email, BO.email]);
    expect(emailsOf(view, 'calendar')).toEqual([BO.email]);
    expect(await vault.list()).toHaveLength(2);

    await api.call('DELETE', `/v1/google/gmail/accounts/${BO.sub}`);
    view = await overview(api);
    expect([emailsOf(view, 'gmail'), emailsOf(view, 'calendar')]).toEqual([[ANA.email], [BO.email]]);
    expect(google.revoked).toEqual([]);

    const token = await vault.get(`google-refresh-token:${BO.sub}`);
    await api.call('DELETE', `/v1/google/calendar/accounts/${BO.sub}`);
    expect(google.revoked).toEqual([token]);
    expect(await vault.list()).toEqual([`google-refresh-token:${ANA.sub}`]);
    await expect(api.call('DELETE', `/v1/google/calendar/accounts/${BO.sub}`)).rejects.toThrow(/no such account/);
  });

  it('uninstalls every Gmail account, cancels pending Gmail sign-in, and preserves Calendar across restart', async ({ expect }) => {
    const { api, daemon, home, google, vault } = await start();
    await connect(api, 'gmail');
    await connect(api, 'calendar', ANA.sub);
    google.user = BO;
    await connect(api, 'gmail');
    const groups = { 'mcp__orbit-gmail:reads': 'ask', 'mcp__orbit-calendar:reads': 'allow', 'mcp__orbit-gmail:writes': 'deny' };
    const permissions = await api.call<Record<string, unknown>>('GET', '/v1/permissions');
    await api.call('PUT', '/v1/permissions', { ...permissions, groups });
    const pending = await startLogin(api, 'gmail', BO.sub);

    const view = await api.call<Overview>('DELETE', '/v1/google/gmail');
    expect(view.login).toBeNull();
    expect(emailsOf(view, 'gmail')).toEqual([]);
    expect(emailsOf(view, 'calendar')).toEqual([ANA.email]);
    expect((await fetch(pending)).ok).toBe(false);
    expect(await vault.list()).toEqual([`google-refresh-token:${ANA.sub}`]);
    await daemon.stop();

    const restarted = (await boot(home, google)).api;
    const saved = await restarted.call<{ groups: Record<string, string> }>('GET', '/v1/permissions');
    expect(saved.groups).toEqual({ 'mcp__orbit-gmail:writes': 'deny' });
    const tools = await restarted.call<{ tools: { name: string }[] }>('GET', '/v1/tools');
    expect(tools.tools.some(({ name }) => name.startsWith('mcp__orbit-gmail__'))).toBe(false);
    google.answers['GET /calendar/users/me/calendarList'] = { items: [] };
    const session = await Session.create(restarted);
    await session.send(call('mcp__orbit-calendar__list_calendars', { account: ANA.email }));
    await session.approveAll();
    expect((await session.results())[0]?.status).toBe('ok');
  });

  it('asks before each call, and sends it as the account that the call names', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.user = BO;
    await connect(api, 'gmail');
    google.answers = {
      'GET /gmail/users/me/messages': { messages: [{ id: 'm1' }] },
      'GET /gmail/users/me/messages/m1': { id: 'm1', threadId: 't1', snippet: 'See you', payload: { headers: [{ name: 'Subject', value: 'Lunch' }, { name: 'X-Other', value: 'left-out' }] } },
    };
    const session = await Session.create(api);
    await api.call('PUT', '/v1/google/gmail/default', { account: BO.sub });
    const waiting = await session.send(call('mcp__orbit-gmail__search_messages', { account: BO.email, query: 'lunch' }));
    expect(waiting.approvals).toMatchObject([{ input: { account: BO.email } }]);
    await api.call('PUT', '/v1/google/gmail/default', { account: ANA.sub });
    expect(google.requests).toEqual([]);
    await session.approveAll();
    const [result] = await session.results();
    expect(result).toMatchObject({ status: 'ok', output: expect.stringContaining('Lunch') });
    expect(result?.output).not.toContain('left-out');
    expect(google.requests.map(({ email }) => email)).toEqual([BO.email, BO.email]);
  });

  it('sends a call once more with a new token when Google rejects the old one', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'sheets');
    google.answers = { 'PUT /sheets/spreadsheets/s1/values/A1': { updatedCells: 1 } };
    google.dropAccessTokens();
    const session = await Session.create(api);
    await session.send(call('mcp__orbit-sheets__write_range', { account: ANA.email, id: 's1', range: 'A1', values: [['x']] }));
    await session.approveAll();
    expect((await session.results())[0]).toMatchObject({ status: 'ok' });
    expect(google.requests).toMatchObject([{ email: ANA.email, body: { values: [['x']] } }]);
    expect(google.refreshes).toHaveLength(1);
  });

  it('refuses a second Google account with the address of a saved one', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.user = { sub: '2001', email: ANA.email };
    const view = await connect(api, 'gmail');
    expect(view.login?.error).toContain('now belongs to another Google account');
    expect(accountsOf(view, 'gmail').map(({ id }) => id)).toEqual([ANA.sub]);
  });

  it('leaves a connector alone that already has the name of a Google server', async ({ expect }) => {
    const google = await MockGoogle.start();
    const server = { type: 'stdio', command: process.execPath, args: [everythingServer], env: {}, secretEnv: {} };
    const home = makeHome({}, CREDENTIALS);
    writeFileSync(join(home.path, 'secrets.json'), JSON.stringify({ ...CREDENTIALS, 'mcp-connectors': { 'orbit-sites': { enabled: true, safeTools: [], server } } }));
    const { api } = await boot(home, google);
    await connect(api, 'sites');
    const session = await Session.create(api);
    await session.send(call('mcp__orbit-sites__echo', { message: 'still here' }));
    await session.approveAll();
    expect((await session.results())[0]).toMatchObject({ status: 'ok', output: expect.stringContaining('still here') });
  });

  it('refuses a call for an account that this service does not have', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    const session = await Session.create(api);
    await session.send(call('mcp__orbit-gmail__search_messages', { account: BO.email, query: 'lunch' }));
    await session.approveAll();
    expect((await session.results())[0]?.status).toBe('error');
    expect(google.requests).toEqual([]);
  });
});

describe('a sign-in that ends', () => {
  it.for(['invalid_grant', 'admin_policy_enforced'])('shows Reconnect after %s, and one sign-in brings every service back', async (error, { expect }) => {
    const { api, google, vault, daemon, home } = await start();
    google.answers = { 'GET /drive/files': { files: [] } };
    await connect(api, 'docs');
    await connect(api, 'sites', ANA.sub);
    await daemon.stop();
    const { api: restarted } = await boot(home, google, vault);
    google.refusal = { status: 400, error };
    const session = await Session.create(restarted);
    const list = call('mcp__orbit-sites__list_sites', { account: ANA.email });
    await session.send(list);
    await session.approveAll();
    expect((await session.results())[0]).toMatchObject({ status: 'error', output: expect.stringContaining('Reconnect') });
    const view = await overview(restarted);
    for (const service of ['docs', 'sites'] as const) expect(accountsOf(view, service)[0]?.problem).toEqual(expect.any(String));
    expect(view.login).toBeNull();
    expect(await vault.list()).toEqual([]);

    const asked = google.refreshes.length;
    await session.send(list);
    await session.approveAll();
    expect(google.refreshes).toHaveLength(asked);

    google.refusal = null;
    google.refreshTokens = 'with consent';
    const fixed = await connect(restarted, 'sites', ANA.sub);
    expect(google.authorizations.at(-1)?.get('prompt')).toBe('consent');
    for (const service of ['docs', 'sites'] as const) expect(accountsOf(fixed, service)).toEqual([{ ...accountsOf(view, service)[0], problem: null }]);
  });

  it('changes nothing when the user reconnects with another account', async ({ expect }) => {
    const { api, google } = await start();
    await connect(api, 'gmail');
    google.user = BO;
    const view = await connect(api, 'gmail', ANA.sub);
    expect(view.login?.error).toContain('a different account');
    expect(emailsOf(view, 'gmail')).toEqual([ANA.email]);
  });
});

describe('renewing tokens', () => {
  async function setUp() {
    const google = await MockGoogle.start();
    const home = makeHome();
    const vault = new EncryptedFileKeychain(home.path);
    const oauth = new GoogleOAuth(CLIENT, google.urls, new AbortController().signal);
    const make = () => new GoogleAccounts({ home: home.path, oauth, openVault: async () => vault, secrets: new Secrets({}), log: { info: () => {}, error: () => {} } });
    google.live.set('mock-first-refresh-token', { user: ANA, scopes: scopesOf(['gmail']) });
    const accounts = make();
    const tokens = await oauth.refresh('mock-first-refresh-token');
    await accounts.accept({ ...tokens, refreshToken: 'mock-first-refresh-token', id: ANA.sub, email: ANA.email }, 'gmail');
    google.refreshes.length = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    return { google, vault, accounts, make, home, oauth };
  }
  const closeGate = (google: MockGoogle) => {
    let open = () => {};
    google.tokenGate = new Promise((resolve) => (open = resolve));
    return open;
  };
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('keeps a rotated token for existing services while waiting for more consent', async ({ expect }) => {
    const { accounts, oauth, vault } = await setUp();
    const tokens = await oauth.refresh('mock-first-refresh-token');
    vi.spyOn(oauth, 'refresh').mockResolvedValueOnce({ ...tokens, refreshToken: 'rotated' });
    const missing = await accounts.accept({ ...tokens, id: ANA.sub, email: ANA.email, scopes: scopesOf(['calendar']) }, 'calendar');
    expect(missing).toEqual({ scopes: scopesOf(['gmail', 'calendar']), consent: true });
    expect(accounts.using('calendar')).toEqual([]);
    expect(await vault.get(`google-refresh-token:${ANA.sub}`)).toBe('rotated');
  });

  it('sends one renewal for calls that arrive together', async ({ expect }) => {
    const { accounts, google } = await setUp();
    pass(56 * MINUTE);
    const open = closeGate(google);
    const calls = Promise.all(Array.from({ length: 20 }, () => accounts.accessToken(ANA.sub)));
    await vi.waitFor(() => expect(google.refreshes).toHaveLength(1));
    open();
    expect(new Set(await calls).size).toBe(1);
    expect(google.refreshes).toHaveLength(1);
  });

  it('makes a removal wait for a running renewal, which cannot bring the account back', async ({ expect }) => {
    const { accounts, google, vault } = await setUp();
    pass(56 * MINUTE);
    const open = closeGate(google);
    const token = accounts.accessToken(ANA.sub);
    const removed = accounts.drop(ANA.sub, 'gmail');
    open();
    await expect(token).resolves.toEqual(expect.any(String));
    await expect(removed).resolves.toBe(true);
    expect(accounts.isEmpty).toBe(true);
    expect(await vault.list()).toEqual([]);
    await expect(accounts.accessToken(ANA.sub)).rejects.toThrow(/no longer connected/);
  });

  it('renews in the background within five minutes of the end or after a sleep, and not before', async ({ expect }) => {
    const { accounts, google } = await setUp();
    pass(54 * MINUTE);
    await accounts.renewExpiring();
    expect(google.refreshes).toHaveLength(0);
    pass(2 * MINUTE);
    await accounts.renewExpiring();
    expect(google.refreshes).toHaveLength(1);
    pass(2 * 60 * MINUTE);
    await accounts.renewExpiring();
    expect(google.refreshes).toHaveLength(2);
  });

  it('keeps the current token, and no Reconnect, while Google is only unavailable', async ({ expect }) => {
    const { accounts, google } = await setUp();
    google.refusal = { status: 503, error: 'temporarily_unavailable' };
    pass(56 * MINUTE);
    await expect(accounts.accessToken(ANA.sub)).resolves.toEqual(expect.any(String));
    pass(10 * MINUTE);
    await expect(accounts.accessToken(ANA.sub)).rejects.toThrow('Google answered 503');
    expect(accounts.get(ANA.sub)?.ended).toBeNull();
    google.refusal = null;
    await expect(accounts.accessToken(ANA.sub)).resolves.toEqual(expect.any(String));
  });

  it('replaces a token that Google rejects', async ({ expect }) => {
    const { accounts, google } = await setUp();
    const first = await accounts.accessToken(ANA.sub);
    const [second, third] = await Promise.all([accounts.accessToken(ANA.sub, first), accounts.accessToken(ANA.sub, first)]);
    expect(second).not.toBe(first);
    expect(third).toBe(second);
    expect(google.refreshes).toHaveLength(1);
  });

  it('uses an idle account now and then, so that Google keeps it', async ({ expect }) => {
    const { make, google } = await setUp();
    const accounts = make();
    pass(29 * DAY);
    await accounts.renewIdle(30);
    expect(google.refreshes).toHaveLength(0);
    pass(2 * DAY);
    await accounts.renewIdle(30);
    await accounts.renewIdle(30);
    expect(google.refreshes).toHaveLength(1);
  });

  it('asks for a new sign-in while the keychain does not return the token, and recovers when it does', async ({ expect }) => {
    const { make, vault, google } = await setUp();
    const hidden = vi.spyOn(vault, 'get').mockResolvedValueOnce(null);
    const accounts = make();
    await expect(accounts.accessToken(ANA.sub)).rejects.toThrow(/keychain/);
    expect(accounts.get(ANA.sub)?.ended).toBe('missing');
    expect(google.refreshes).toHaveLength(0);
    hidden.mockRestore();
    await expect(accounts.accessToken(ANA.sub)).resolves.toEqual(expect.any(String));
    expect(accounts.get(ANA.sub)?.ended).toBeNull();
  });

  it('selects the saved Gmail identity independently of migration order', async ({ expect }) => {
    const { home, make } = await setUp();
    const rows = [ANA, BO].map(({ sub: id, email }) => ({ id, email, services: ['gmail', 'calendar'], refreshedAt: 0, ended: null }));
    for (const accounts of [rows, [...rows].reverse()]) {
      for (const { id } of accounts) {
        for (const choice of [{ gmailDefault: id }, { defaults: { gmail: id } }]) {
          writeFileSync(join(home.path, 'google-accounts.json'), JSON.stringify({ accounts, ...choice }));
          const loaded = make();
          expect(loaded.select('gmail', 'default').id).toBe(id);
          expect(loaded.setDefault('calendar', id)).toBe(true);
          expect(make().select('gmail', 'DEFAULT').id).toBe(id);
        }
      }
    }
  });

  it('carries a legacy Gmail choice forward when saving a different service default', async ({ expect }) => {
    const { home, make } = await setUp();
    const boEmail = `bo@${'a'.repeat(62)}.example.com`;
    const accounts = [ANA, { ...BO, email: boEmail }].map(({ sub: id, email }) => ({ id, email, services: ['gmail', 'calendar'], refreshedAt: 0, ended: null }));
    const path = join(home.path, 'google-accounts.json');
    const original = JSON.stringify({ accounts, gmailDefault: BO.sub });
    writeFileSync(path, original);
    const loaded = make();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(loaded.using('gmail')[0]).toMatchObject({ id: BO.sub, email: boEmail, nickname: 'default' });
    expect(loaded.get(ANA.sub)?.nickname).toBe(ANA.email);
    expect(loaded.select('gmail', 'default').id).toBe(BO.sub);
    expect(loaded.select('gmail', '   ').id).toBe(BO.sub);
    writeFileSync(path, JSON.stringify({ accounts: accounts.map(account => ({ ...account, nickname: 'work' })) }));
    expect(() => make().select('gmail', 'WORK')).toThrow(/matches several/);
    writeFileSync(path, original);
    expect(loaded.using('calendar')[0]?.email).toBe(ANA.email);
    const connection = loaded.get(ANA.sub)?.connections?.calendar;
    const gmailConnection = loaded.get(ANA.sub)?.connections?.gmail;
    expect(connection).toEqual(expect.any(String));
    expect(gmailConnection).toEqual(expect.any(String));
    expect(loaded.setDefault('calendar', BO.sub)).toBe(true);
    expect(readFileSync(path, 'utf8')).not.toContain('gmailDefault');
    expect(make().using('gmail')[0]?.email).toBe(boEmail);
    expect(make().get(ANA.sub)?.connections).toEqual({ calendar: connection, gmail: gmailConnection });
  });

  it('loads the first Gmail account when the file has no default or a stale one', async ({ expect }) => {
    const { home, make } = await setUp();
    const accounts = [ANA, BO].map(({ sub: id, email }) => ({ id, email, services: ['gmail'], refreshedAt: 0, ended: null }));
    for (const gmailDefault of [undefined, 'removed']) {
      writeFileSync(join(home.path, 'google-accounts.json'), JSON.stringify({ accounts, gmailDefault }));
      expect(make().using('gmail')[0]?.email).toBe(ANA.email);
    }
  });

  it('names the file when the saved accounts cannot be read', async ({ expect }) => {
    const { make, home } = await setUp();
    writeFileSync(join(home.path, 'google-accounts.json'), '{');
    expect(make).toThrow(/google-accounts\.json is not valid/);
  });
});

describe('checking and confirming a Calendar change', () => {
  const create = 'mcp__orbit-calendar__create_event';
  const update = 'mcp__orbit-calendar__update_event';
  const path = '/calendar/calendars/primary/events';
  const slot = { start: '2026-11-01T06:00:00Z', end: '2026-11-01T07:00:00Z' };
  const draft = { title: 'Lesson', ...slot, attendees: [BO.email] };
  const page = { timeZone: 'America/New_York', items: [] };
  const busy = { id: 'busy', status: 'confirmed', summary: 'Private visit', start: { dateTime: slot.start }, end: { dateTime: slot.end } };
  type Preview = { token: string; overlaps: unknown[]; guests: string[]; alternative: typeof slot };

  async function pending(tool = create, input: object = draft) {
    const { google, api } = await start();
    await connect(api, 'calendar');
    await runEverything(api);
    google.answers[`GET ${path}`] = page;
    google.answers[`POST ${path}`] = { id: 'created' };
    const session = await Session.create(api);
    const { approvals } = await session.send(call(tool, { account: ANA.email, ...input }));
    const id = approvals[0]?.callId;
    if (!id) throw new Error('Calendar write escaped review.');
    const review = (body: unknown = {}) => api.call<Preview>('POST', `/v1/sessions/${session.id}/calendar/${id}`, body);
    return { google, api, session, review, id };
  }

  it('requires a private check even in Run everything and invalidates a taken alternative on dispatch', async ({ expect }) => {
    const { google, session, review, id } = await pending();
    await expect(session.decide(id, 'approve')).rejects.toThrow(/availability/);
    expect(google.requests).toEqual([]);
    google.answers[`GET ${path}`] = { ...page, nextPageToken: 'more' };
    google.answers[`GET ${path}?pageToken=more`] = { ...page, items: [busy] };
    const first = await review();
    expect(JSON.stringify(first)).not.toContain('Private visit');
    expect(first.overlaps).toHaveLength(1);
    expect(first.guests).toEqual([BO.email]);
    expect(first.alternative).toEqual({ start: '2026-11-01T07:00:00.000Z', end: '2026-11-01T08:00:00.000Z' });
    const next = await review({ slot: first.alternative });
    expect(next.overlaps).toEqual([]);
    await expect(review({ token: first.token })).rejects.toThrow(/expired/);
    google.answers[`GET ${path}?pageToken=more`] = { ...page, items: [{ ...busy, start: { dateTime: slot.end }, end: { dateTime: '2026-11-01T08:00:00Z' } }] };
    await review({ token: next.token });
    await session.settled();
    expect(google.requests.every(r => r.method === 'GET')).toBe(true);
    expect(await session.results()).toMatchObject([{ status: 'denied', output: expect.stringContaining('Nothing was saved') }]);
  });

  describe('an event of the user alone, in Auto-review', () => {
    async function add(input: object, items: object[] = []) {
      const { google, api } = await start({}, JSON.stringify(ordinary));
      await connect(api, 'calendar');
      google.answers[`GET ${path}`] = { ...page, items };
      google.answers[`POST ${path}`] = { id: 'created' };
      const session = await Session.create(api);
      const view = await session.send(call(create, { account: ANA.email, title: 'Focus time', ...slot, ...input }));
      return { google, session, approvals: view.approvals, posts: () => google.requests.filter((request) => request.method === 'POST') };
    }

    it('is saved without a question when the time is free', async ({ expect }) => {
      const { approvals, posts, session } = await add({});
      expect(approvals).toEqual([]);
      expect(posts()).toHaveLength(1);
      expect(await session.results()).toMatchObject([{ status: 'ok' }]);
    });

    it.for([
      ['the time is taken', {}, [busy]],
      ['it has a guest', { attendees: [BO.email] }, []],
      ['it goes into another calendar', { calendarId: 'family' }, []],
    ] as const)('still asks when %s', async ([, input, items], { expect }) => {
      const { approvals, posts } = await add(input, [...items]);
      expect(approvals).toMatchObject([{ tool: create }]);
      expect(posts()).toEqual([]);
    });
  });

  it('can keep an overlap once and rechecks the selected calendar before notifying guests', async ({ expect }) => {
    const { google, session, review } = await pending();
    google.answers['GET /calendar/calendars/family/events'] = { ...page, items: [busy, busy] };
    const checked = await review({ calendars: ['family'] });
    expect(checked.overlaps).toHaveLength(1);
    await review({ token: checked.token });
    await session.settled();
    await expect(review({ token: checked.token })).rejects.toThrow(/expired/);
    expect(google.requests.map(r => r.method)).toEqual(['GET', 'GET', 'GET', 'GET', 'POST']);
    expect(google.requests.at(-1)?.query.get('sendUpdates')).toBe('all');
  });

  it('fails closed on a missing page, then honors revoked read access and cancellation', async ({ expect }) => {
    const { api, session, review, google } = await pending();
    google.answers[`GET ${path}`] = { ...page, nextPageToken: 'more' };
    await expect(review()).rejects.toThrow(/all events on primary/);
    await api.call('PUT', '/v1/tools/mcp__orbit-calendar__list_events/rule', { rule: 'deny' });
    await expect(review()).rejects.toThrow(/permissions/);
    await session.decideNext('deny');
    expect(google.requests.map(r => r.method)).toEqual(['GET', 'GET']);
  });

  it('resolves partial edits, skips only the edited instance and rejects a changed original', async ({ expect }) => {
    const { google, session, review } = await pending(update, { eventId: 'busy', end: '2026-11-01T08:00:00Z' });
    const original = { ...busy, etag: 'one', attendees: [{ email: BO.email }] };
    google.answers[`GET ${path}/busy`] = { ...original, recurrence: ['RRULE:FREQ=DAILY'] };
    await expect(review()).rejects.toThrow(/one occurrence/);
    google.answers[`GET ${path}/busy`] = original;
    google.answers[`GET ${path}`] = { ...page, items: [busy, { ...busy, id: 'free', transparency: 'transparent' }, { id: 'gone', status: 'cancelled' }] };
    const checked = await review();
    expect(checked.overlaps).toEqual([]);
    expect(checked.guests).toEqual([BO.email]);
    google.answers[`GET ${path}/busy`] = { ...original, etag: 'two' };
    await review({ token: checked.token });
    await session.settled();
    expect(google.requests.every(r => r.method === 'GET')).toBe(true);
  });

  it('confirms an edited slot, preserves omitted guests, and sends a conditional patch exactly once', async ({ expect }) => {
    const { google, session, review } = await pending(update, { eventId: 'busy', start: '2026-11-01T06:15:00Z', location: 'School' });
    google.answers[`GET ${path}/busy`] = { ...busy, etag: '"v1"', attendees: [{ email: BO.email }] };
    google.answers[`PATCH ${path}/busy`] = { id: 'busy' };
    const moved = { start: '2026-11-01T14:30:00+05:45', end: '2026-11-01T15:00:00+05:45' };
    const checked = await review({ slot: moved });
    expect(checked).toMatchObject({ guests: [BO.email], ...moved });
    await review({ token: checked.token });
    await session.settled();
    expect(google.requests.filter(r => r.method === 'PATCH')).toMatchObject([{
      ifMatch: '"v1"', path: `${path}/busy`, body: { location: 'School', start: { dateTime: moved.start }, end: { dateTime: moved.end } },
    }]);
    expect(google.requests.at(-1)?.body).not.toHaveProperty('attendees');
  });

  it('expires after five minutes and invalidates a review after reconnecting the same email', async ({ expect }) => {
    const { google, api, session, review } = await pending();
    const first = await review();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * MINUTE);
    try {
      await expect(review({ token: first.token })).rejects.toThrow(/expired/);
    } finally {
      clock.mockRestore();
    }
    const second = await review();
    await api.call('DELETE', `/v1/google/calendar/accounts/${ANA.sub}`);
    await connect(api, 'calendar');
    await expect(review({ token: second.token })).rejects.toThrow(/expired/);
    expect(google.requests.map(r => r.method)).toEqual(['GET', 'GET']);
    await session.decideNext('deny');
  });

  it('requires offsets on a repeated hour before reading anything', async ({ expect }) => {
    const { google, session, review } = await pending(create, { ...draft, start: '2026-11-01T01:30:00' });
    await expect(review()).rejects.toThrow(/offset/);
    expect(google.requests).toEqual([]);
    const resolved = await review({ slot: { start: '2026-11-01T01:30:00-05:00', end: '2026-11-01T02:00:00-05:00' } });
    expect(resolved.overlaps).toEqual([]);
    await session.decideNext('deny');
    expect(google.requests.map(r => r.method)).toEqual(['GET']);
  });

  it('uses a 25-hour all-day interval across a repeated hour and respects an adjacent booking', async ({ expect }) => {
    const { google, session, review } = await pending(create, { ...draft, start: '2026-11-01', end: '2026-11-02' });
    google.answers[`GET ${path}`] = { ...page, items: [
      { ...busy, start: { dateTime: '2026-11-02T04:30:00Z' }, end: { dateTime: '2026-11-02T05:00:00Z' } },
      { ...busy, id: 'next', start: { dateTime: '2026-11-02T05:00:00Z' }, end: { dateTime: '2026-11-02T06:00:00Z' } },
    ] };
    expect((await review()).overlaps).toHaveLength(1);
    await session.decideNext('deny');
  });
});
