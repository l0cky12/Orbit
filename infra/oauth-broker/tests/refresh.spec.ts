import { describe, expect, it, vi } from 'vitest';
import { call, env, mockProvider } from './harness';

const refresh = (provider: string, body: BodyInit, contentType = 'application/json') =>
  call(`/oauth/${provider}/refresh`, { method: 'POST', body, headers: { 'content-type': contentType } });
const BODY = JSON.stringify({ refresh_token: 'placeholder-refresh' });

describe('POST /oauth/:provider/refresh', () => {
  it.each(['google', 'github', 'slack', 'linear'])('refreshes at %s with the secret and returns the reply', async (provider) => {
    const reply = { access_token: 'placeholder-new', refresh_token: 'placeholder-rotated', expires_in: 28800 };
    const sent = mockProvider(() => Response.json(reply));
    const response = await refresh(provider, BODY);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(reply);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(sent[0]!.form).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'placeholder-refresh',
      client_id: `${provider}-id`,
      client_secret: `${provider}-placeholder-secret`,
    });
  });

  it.each([
    ['a refused token', () => Response.json({ error: 'bad_refresh_token' }), 400, 'bad_refresh_token'],
    ['a provider rate limit', () => Response.json({ error: 'slow_down' }, { status: 429 }), 502, 'provider_unavailable'],
    ['a server error', () => Response.json({ error: 'oops' }, { status: 500 }), 502, 'provider_unavailable'],
    ['a reply that is not JSON', () => new Response('<html>'), 502, 'provider_unavailable'],
  ])('separates retry from sign-in again after %s', async (_, reply, status, error) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockProvider(reply);
    const response = await refresh('github', BODY);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(error);
    expect(logged).not.toContain('placeholder-refresh');
    expect(logged).not.toContain(env.GITHUB_CLIENT_SECRET);
  });

  it.each([
    ['a form', 'refresh_token=placeholder-refresh', 'application/x-www-form-urlencoded', 400],
    ['plain text', BODY, 'text/plain', 400],
    ['broken JSON', '{', 'application/json', 400],
    ['null', 'null', 'application/json', 400],
    ['no token', '{}', 'application/json', 400],
    ['a token of the wrong type', '{"refresh_token":["a"]}', 'application/json', 400],
    ['a large body', JSON.stringify({ refresh_token: 'a'.repeat(9_000) }), 'application/json', 413],
  ])('refuses %s without a provider request', async (_, body, contentType, status) => {
    const sent = mockProvider(() => Response.json({}));
    expect((await refresh('github', body, contentType)).status).toBe(status);
    expect(sent).toHaveLength(0);
  });
});
