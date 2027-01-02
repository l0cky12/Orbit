import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, fakeGitHub, report, send, useOwnHour } from './harness';

useOwnHour();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('routes', () => {
  it.each(['/', '/v1', '/v2/reports', '/V1/reports', '/v1/telemetry', '/constructor', '/__proto__'])(
    'answers 404 for %s',
    async (path) => {
      const response = await call(path, { method: 'POST' });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    },
  );

  it.each([
    ['GET', '/v1/reports', 'POST'],
    ['PUT', '/v1/reports', 'POST'],
    ['OPTIONS', '/v1/reports', 'POST'],
    ['POST', '/health', 'GET'],
    ['DELETE', '/v1/reports/3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10', 'GET'],
    ['POST', '/v1/private/0', 'GET'],
  ])('refuses %s on %s', async (method, path, allowed) => {
    const response = await call(path, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe(allowed);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('answers ok when configured', async () => {
    const response = await call('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it.each([
    { GITHUB_APP_ID: '' },
    { GITHUB_APP_ID: 'a b' },
    { GITHUB_APP_INSTALLATION_ID: '' },
    { GITHUB_APP_INSTALLATION_ID: '1/../2' },
    { GITHUB_APP_PRIVATE_KEY: '' },
    { GITHUB_APP_PRIVATE_KEY: 'not a key' },
    { GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----' },
    { KV_REST_API_URL: '' },
    { KV_REST_API_TOKEN: '' },
    { GLOBAL_LIMIT_PER_HOUR: '0' },
    { GLOBAL_LIMIT_PER_HOUR: 'many' },
  ])('answers 503 for the setting %j', async (change) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call('/health', {}, change);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'service_misconfigured' });
  });

  it('answers 503 when the database refuses the token', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call('/health', {}, { KV_REST_API_TOKEN: 'wrong' });
    expect([response.status, await response.json()]).toEqual([503, { error: 'storage_unavailable' }]);
  });

  it('answers 503 and files nothing when the settings are wrong', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const github = fakeGitHub();
    expect((await send(report, {}, { GITHUB_APP_PRIVATE_KEY: '' })).status).toBe(503);
    expect(github.sent).toEqual([]);
  });
});
