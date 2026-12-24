import { afterEach, describe, expect, it, vi } from 'vitest';
import { call } from './harness';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('routes', () => {
  it.each(['/', '/v1', '/v1/telemetry/', '/v1/telemetry/extra', '/v2/telemetry', '/V1/telemetry', '/healthz', '/constructor', '/__proto__'])(
    'answers 404 for %s',
    async (path) => {
      const { response } = await call(path, { method: 'POST' });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    },
  );

  it.each([
    ['GET', '/v1/telemetry', 'POST'],
    ['PUT', '/v1/telemetry', 'POST'],
    ['OPTIONS', '/v1/telemetry', 'POST'],
    ['POST', '/health', 'GET'],
  ])('refuses %s on %s', async (method, path, allowed) => {
    const { response } = await call(path, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe(allowed);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('health', () => {
  it('answers ok', async () => {
    const { response, points } = await call('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(points).toEqual([]);
  });

  it('answers 503 without a salt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response } = await call('/health', {}, { INSTALL_ID_SALT: '' });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'worker_misconfigured' });
  });
});
