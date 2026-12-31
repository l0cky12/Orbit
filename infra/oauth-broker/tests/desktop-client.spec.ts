import { describe, expect, it } from 'vitest';
import { call } from './harness';

const client = { GOOGLE_DESKTOP_CLIENT_ID: '1234-placeholder.apps.googleusercontent.com', GOOGLE_DESKTOP_CLIENT_SECRET: 'desktop-placeholder-secret' };

describe('GET /oauth/google/desktop-client', () => {
  it('gives a build the Desktop client, and never the client of the broker', async () => {
    const response = await call('/oauth/google/desktop-client', {}, client);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: client.GOOGLE_DESKTOP_CLIENT_ID, secret: client.GOOGLE_DESKTOP_CLIENT_SECRET });
  });

  it('answers 503 until both values are set', async () => {
    for (const name of ['GOOGLE_DESKTOP_CLIENT_ID', 'GOOGLE_DESKTOP_CLIENT_SECRET']) {
      const response = await call('/oauth/google/desktop-client', {}, { ...client, [name]: undefined });
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('placeholder');
    }
  });

  it.each(['github', 'slack', 'linear'])('has nothing for %s', async (provider) => {
    const response = await call(`/oauth/${provider}/desktop-client`, {}, client);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('placeholder');
  });
});
