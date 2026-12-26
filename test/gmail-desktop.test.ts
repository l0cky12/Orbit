import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import type { GoogleApps } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME, findClient, GoogleOAuth } from '../src/google/oauth.js';
import { scopesOf } from '../src/google/services.js';
import { call, makeHome, onFileFinished, Session } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';

const desktop = { id: '123456-test.apps.googleusercontent.com', secret: 'mock-desktop-secret' };
type Overview = ReturnType<GoogleApps['overview']>;

it('keeps a local client together and never combines a partial override with the package', ({ expect }) => {
  const file = pathToFileURL(join(makeHome().path, 'desktop-client.json'));
  expect(findClient({ [CLIENT_ID_NAME]: CLIENT.id }, file)).toBeNull();
  writeFileSync(file, JSON.stringify(desktop));
  expect(findClient({}, file)).toEqual({ ...desktop, packaged: true });
  expect(findClient({ [CLIENT_ID_NAME]: CLIENT.id }, file)).toEqual({ ...desktop, packaged: true });
  expect(findClient({ [CLIENT_SECRET_NAME]: CLIENT.secret }, file)).toEqual({ ...desktop, packaged: true });
  expect(findClient({ [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret }, file)).toEqual(CLIENT);
});

it('recommends an update only for a rejected packaged client', async ({ expect }) => {
  const google = await MockGoogle.start();
  google.client = desktop;
  const oauth = new GoogleOAuth({ ...desktop, packaged: true }, google.urls, new AbortController().signal);
  google.refusal = { status: 400, error: 'invalid_request' };
  await expect(oauth.refresh('test')).rejects.toThrow('Google answered 400 invalid_request');
  google.refusal = { status: 400, error: 'invalid_request', error_description: 'client_secret is missing' };
  await expect(oauth.refresh('test')).rejects.toThrow('Check for an update');
  google.refusal = { status: 401, error: 'invalid_client' };
  await expect(oauth.refresh('test')).rejects.toThrow('Check for an update');
});

it('connects only Gmail with the packaged client, refreshes after restart, and keeps manual accounts separate', async ({ expect }) => {
  const home = makeHome();
  const google = await MockGoogle.start();
  google.client = desktop;
  const desktopClientFile = pathToFileURL(join(home.path, 'desktop-client.json'));
  writeFileSync(desktopClientFile, JSON.stringify(desktop));
  const boot = async () => {
    const daemon = await startDaemon(home.path, { google: { urls: google.urls, desktopClientFile }, keychain: 'encrypted-file' });
    onFileFinished(() => daemon.stop());
    const api = new ApiClient(daemon.url, daemon.token);
    const overview = () => api.call<Overview>('GET', '/v1/google');
    const login = (service: string) => api.call<Overview>('POST', '/v1/google/login', { service });
    return { daemon, api, overview, login };
  };
  const first = await boot();
  const { services } = await first.overview();
  expect(services.filter((service) => service.configured).map(({ id }) => id)).toEqual(['gmail']);
  await expect(first.login('docs')).rejects.toThrow(/not set up/);
  const page = new URL((await first.login('gmail')).login?.url ?? '');
  expect(page.href).not.toContain(desktop.secret);
  expect(page.searchParams.get('client_id')).toBe(desktop.id);
  expect(page.searchParams.get('scope')?.split(' ')).toEqual(['openid', 'email', ...scopesOf(['gmail'])]);
  expect((await fetch(page)).status).toBe(200);
  await first.daemon.stop();

  const again = await boot();
  expect((await again.overview()).services[0]?.accounts).toMatchObject([{ email: ANA.email, problem: null }]);
  google.answers = {
    'GET /gmail/users/me/messages': { messages: [{ id: 'm1' }] },
    'GET /gmail/users/me/messages/m1': { id: 'm1', threadId: 't1', payload: { mimeType: 'text/plain', body: { data: Buffer.from('Test mail').toString('base64url') } } },
    'POST /gmail/users/me/drafts': { id: 'draft1' },
    'POST /gmail/users/me/messages/send': { id: 'sent1', threadId: 't1' },
  };
  const mail = { to: [ANA.email], subject: 'Orbit test', body: 'Test mail' };
  const session = await Session.create(again.api);
  for (const [tool, input, expected] of [
    ['search_messages', { query: 'Orbit' }, 'm1'],
    ['read_message', { id: 'm1' }, 'Test mail'],
    ['create_draft', mail, 'draft1'],
    ['send_message', mail, 'sent1'],
  ] as const) {
    const before = google.requests.length;
    const pending = await session.send(call(`mcp__orbit-gmail__${tool}`, { account: ANA.email, ...input }));
    expect(pending.approvals).toHaveLength(1);
    expect(google.requests).toHaveLength(before);
    await session.decideNext('approve');
    expect((await session.results()).at(-1)).toMatchObject({ status: 'ok', output: expect.stringContaining(expected) });
  }
  expect(google.refreshes).toHaveLength(1);
  await again.daemon.stop();

  const local = { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret };
  writeFileSync(join(home.path, 'secrets.json'), JSON.stringify(local));
  google.client = CLIENT;
  const manual = await boot();
  expect((await manual.overview()).services[0]?.accounts).toEqual([]);
  expect((await fetch((await manual.login('calendar')).login?.url ?? '')).status).toBe(200);
  await manual.daemon.stop();

  writeFileSync(join(home.path, 'secrets.json'), '{}');
  google.client = desktop;
  const restored = await boot();
  await restored.api.call('DELETE', `/v1/google/gmail/accounts/${ANA.sub}`);
  expect(google.revoked).toEqual(google.refreshes);
  expect((await restored.overview()).services[0]?.accounts).toEqual([]);
});
