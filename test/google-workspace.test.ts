import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import type { GoogleApps } from '../src/google/apps.js';
import type { ServiceId } from '../src/google/services.js';
import { makeHome, onFileFinished } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';

type Overview = ReturnType<GoogleApps['overview']>;

const permissions: Record<ServiceId, string[]> = {
  gmail: ['gmail.readonly', 'gmail.compose'],
  calendar: ['calendar.calendarlist.readonly', 'calendar.events'],
  sheets: ['spreadsheets', 'drive.metadata.readonly'],
  docs: ['documents', 'drive.metadata.readonly'],
  sites: ['drive.metadata.readonly'],
  drive: ['drive.metadata.readonly'],
  tasks: ['tasks'],
  slides: ['presentations', 'drive.metadata.readonly'],
  contacts: ['contacts.readonly'],
};

it('asks only for the chosen Google app and never connects another app with overlapping permissions', async ({ expect }) => {
  const home = makeHome();
  const google = await MockGoogle.start();
  const desktopClientFile = pathToFileURL(join(home.path, 'desktop-client.json'));
  writeFileSync(desktopClientFile, JSON.stringify(CLIENT));
  const daemon = await startDaemon(home.path, { google: { urls: google.urls, desktopClientFile }, keychain: 'encrypted-file' });
  onFileFinished(() => daemon.stop());
  const api = new ApiClient(daemon.url, daemon.token);

  for (const [service, scopes] of Object.entries(permissions)) {
    const { login } = await api.call<Overview>('POST', '/v1/google/login', { service });
    const page = new URL(login?.url ?? '');
    const asked = page.searchParams.get('scope')?.split(' ');
    expect(asked?.sort()).toEqual(['openid', 'email', ...scopes.map((scope) => `https://www.googleapis.com/auth/${scope}`)].sort());
    expect((await fetch(page)).status).toBe(200);
    const { services } = await api.call<Overview>('GET', '/v1/google');
    expect(services.filter(({ accounts }) => accounts.length > 0).map(({ id }) => id)).toEqual([service]);
    await api.call('DELETE', `/v1/google/${service}/accounts/${ANA.sub}`);
  }
  expect(google.revoked).toHaveLength(Object.keys(permissions).length);
});
