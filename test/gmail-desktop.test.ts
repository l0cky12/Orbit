import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it, onTestFinished } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import type { GoogleApps } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME, findClient, GoogleOAuth } from '../src/google/oauth.js';
import { scopesOf, ServiceId } from '../src/google/services.js';
import { call, makeHome, onFileFinished, Session } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';

const desktop = { id: '123456-test.apps.googleusercontent.com', secret: 'mock-desktop-secret' };
type Overview = ReturnType<GoogleApps['overview']>;

it('keeps a local client together and never combines a partial override with the package', ({ expect }) => {
  const file = pathToFileURL(join(makeHome().path, 'desktop-client.json'));
  expect(findClient({ [CLIENT_ID_NAME]: CLIENT.id }, file)).toBeNull();
  writeFileSync(file, JSON.stringify(desktop));
  for (const id of [undefined, '  ', CLIENT.id, ` ${CLIENT.id} `]) {
    for (const secret of [undefined, '  ', CLIENT.secret, ` ${CLIENT.secret} `]) {
      const stored: Record<string, string> = {};
      if (id) stored[CLIENT_ID_NAME] = id;
      if (secret) stored[CLIENT_SECRET_NAME] = secret;
      expect(findClient(stored, file)).toEqual(id?.trim() && secret?.trim() ? CLIENT : { ...desktop, packaged: true });
    }
  }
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

it('connects each service with the packaged client, refreshes after restart, and keeps manual accounts separate', async ({ expect }) => {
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
  expect(services.filter((service) => service.configured).map(({ id }) => id)).toEqual(ServiceId.options);
  const docs = await first.login('docs');
  expect(docs.login?.service).toBe('docs');
  expect(new URL(docs.login?.url ?? '').searchParams.get('scope')?.split(' ')).toEqual(['openid', 'email', ...scopesOf(['docs'])]);
  await first.api.call('POST', '/v1/google/login/cancel', {});
  for (const service of ServiceId.options) {
    const { login } = await first.login(service);
    expect(login?.service).toBe(service);
    const page = new URL(login?.url ?? '');
    expect(page.href).not.toContain(desktop.secret);
    expect(page.searchParams.get('client_id')).toBe(desktop.id);
    expect((await fetch(page)).status).toBe(200);
  }
  await first.daemon.stop();

  const again = await boot();
  for (const service of (await again.overview()).services) expect(service.accounts).toEqual([{ id: ANA.sub, email: ANA.email, nickname: 'default', problem: null }]);
  google.answers = {
    'GET /calendar/users/me/calendarList': { items: [{ id: 'work', summary: 'Meetings' }] },
    'GET /sheets/spreadsheets/s1': { properties: { title: 'Budget' } },
    'GET /docs/documents/d1': { title: 'Proposal' },
    'GET /drive/files': { files: [{ id: 'site1', name: 'Intranet' }] },
    'GET /drive/files/f1': { id: 'f1', name: 'Receipts' },
    'GET /tasks/users/@me/lists': { items: [{ id: 'tasks1', title: 'Errands' }] },
    'GET /slides/presentations/p1': { presentationId: 'p1', title: 'Pitch' },
    'GET /people/people/me/connections': { connections: [{ names: [{ displayName: 'Taylor' }] }] },
    'GET /gmail/users/me/messages': { messages: [{ id: 'm1' }] },
    'GET /gmail/users/me/messages/m1': { id: 'm1', threadId: 't1', payload: { mimeType: 'text/plain', body: { data: Buffer.from('Test mail').toString('base64url') } } },
    'POST /gmail/users/me/drafts': { id: 'draft1' },
    'POST /gmail/users/me/messages/send': { id: 'sent1', threadId: 't1' },
  };
  const mail = { to: [ANA.email], subject: 'Skydocked test', body: 'Test mail' };
  const session = await Session.create(again.api);
  for (const [tool, input, expected] of [
    ['calendar__list_calendars', {}, 'Meetings'],
    ['sheets__get_spreadsheet', { id: 's1' }, 'Budget'],
    ['docs__read_document', { id: 'd1' }, 'Proposal'],
    ['sites__list_sites', {}, 'Intranet'],
    ['drive__get_file_metadata', { id: 'f1' }, 'Receipts'],
    ['tasks__list_task_lists', {}, 'Errands'],
    ['slides__read_presentation', { id: 'p1' }, 'Pitch'],
    ['contacts__list_contacts', {}, 'Taylor'],
    ['gmail__search_messages', { query: 'Skydocked' }, 'm1'],
    ['gmail__read_message', { id: 'm1' }, 'Test mail'],
    ['gmail__create_draft', mail, 'draft1'],
    ['gmail__send_message', mail, 'sent1'],
  ] as const) {
    const before = google.requests.length;
    const pending = await session.send(call(`mcp__orbit-${tool}`, { account: ANA.email, ...input }));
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
  for (const service of (await manual.overview()).services) expect(service.accounts).toEqual([]);
  expect((await fetch((await manual.login('calendar')).login?.url ?? '')).status).toBe(200);
  await manual.daemon.stop();

  writeFileSync(join(home.path, 'secrets.json'), '{}');
  google.client = desktop;
  const restored = await boot();
  for (const service of ServiceId.options) {
    expect(google.revoked).toEqual([]);
    await restored.api.call('DELETE', `/v1/google/${service}/accounts/${ANA.sub}`);
  }
  expect(google.revoked).toEqual(google.refreshes);
  for (const service of (await restored.overview()).services) expect(service.accounts).toEqual([]);
});

describe('package-gmail', () => {
  const served = { id: '1234-served.apps.googleusercontent.com', secret: 'served-google-client-secret' };
  /** Stands in for the Worker that serves the client. */
  const serve = async (status: number, body: unknown) => {
    const server = createServer((_request, response) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth/google/desktop-client`;
  };
  const run = async (env: Record<string, string>) => {
    const root = makeHome().path;
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'dist', 'google'), { recursive: true });
    const file = join(root, 'dist', 'google', 'desktop-client.json');
    copyFileSync(new URL('../scripts/package-gmail.mjs', import.meta.url), join(root, 'scripts', 'package-gmail.mjs'));
    const child = spawn(process.execPath, [join(root, 'scripts', 'package-gmail.mjs')], { env: { PATH: process.env.PATH ?? '', ...env } });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk));
    const status = await new Promise((resolve) => child.on('close', resolve));
    return { status, output, client: existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown) : null };
  };

  it('gives a build without credentials the client that sign-in needs', async ({ expect }) => {
    const build = await run({ SKYDOCKED_GOOGLE_CLIENT_URL: await serve(200, served) });
    expect(build).toMatchObject({ status: 0, client: served });
    expect(build.output).not.toContain(served.secret);
  });

  it.for([
    ['the service is down', 503, { error: 'provider_not_configured' }],
    ['the answer is not a Google client', 200, { id: 'someone-else', secret: 'x' }],
  ] as const)('never omits the client silently when %s', async ([, status, body], { expect }) => {
    const env = { SKYDOCKED_GOOGLE_CLIENT_URL: await serve(status, body) };
    const local = await run(env);
    expect(local).toMatchObject({ status: 0, client: null });
    expect(local.output).toContain('cannot sign in to Google');
    const release = await run({ ...env, SKYDOCKED_REQUIRE_GOOGLE_CLIENT: '1' });
    expect(release.status).not.toBe(0);
    expect(release.output).toContain('SKYDOCKED_GOOGLE_DESKTOP_CLIENT_ID');
    expect(release.output).toContain('SKYDOCKED_GOOGLE_DESKTOP_CLIENT_SECRET');
    expect(release.client).toBeNull();
  });

  it('still takes the variables that a builder set before the rename', async ({ expect }) => {
    const build = await run({ ORBIT_GOOGLE_DESKTOP_CLIENT_ID: desktop.id, ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET: desktop.secret, SKYDOCKED_GOOGLE_CLIENT_URL: '' });
    expect(build).toMatchObject({ status: 0, client: { id: desktop.id, secret: desktop.secret } });
  });

  it('prefers the client of the builder, and never prints it', async ({ expect }) => {
    const url = { SKYDOCKED_GOOGLE_CLIENT_URL: await serve(200, served), SKYDOCKED_REQUIRE_GOOGLE_CLIENT: '1' };
    const build = await run({ ...url, SKYDOCKED_GOOGLE_DESKTOP_CLIENT_ID: desktop.id, SKYDOCKED_GOOGLE_DESKTOP_CLIENT_SECRET: desktop.secret });
    expect(build).toMatchObject({ status: 0, client: { id: desktop.id, secret: desktop.secret } });
    expect(build.output).not.toContain(desktop.secret);
    const partial = await run({ ...url, SKYDOCKED_GOOGLE_DESKTOP_CLIENT_ID: desktop.id });
    expect(partial.status).not.toBe(0);
    expect(partial.client).toBeNull();
    expect(partial.output).not.toContain(desktop.id);
  });
});
