import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config';
import { call, freshIp, mockProvider, startParams } from './harness';

describe('routes', () => {
  it.each(['/', '/oauth/evil/start', '/oauth/constructor/start', '/oauth/__proto__/start', '/oauth/GitHub/start', '/oauth/github', '/oauth/github/start/'])(
    'answers 404 for %s',
    async (path) => {
      const response = await call(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: 'not_found' });
    },
  );

  it.each([
    ['POST', 'start', 'GET'],
    ['POST', 'callback', 'GET'],
    ['GET', 'refresh', 'POST'],
    ['OPTIONS', 'refresh', 'POST'],
  ])('refuses %s on %s', async (method, action, allowed) => {
    const response = await call(`/oauth/github/${action}`, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe(allowed);
  });
});

describe('configuration', () => {
  it('answers 503 for a provider without credentials', async () => {
    const response = await call(`/oauth/slack/start?${await startParams()}`, {}, { SLACK_CLIENT_SECRET: '' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'provider_not_configured' });
  });

  it.each<[string, Partial<Env>]>([
    ['a short signing key', { STATE_SIGNING_KEY: 'short' }],
    ['an http origin', { PUBLIC_ORIGIN: 'http://oauth.example.com' }],
    ['an origin with a path', { PUBLIC_ORIGIN: 'https://oauth.example.com/' }],
    ['half of the Turnstile keys', { TURNSTILE_SITE_KEY: 'site' }],
  ])('stops with %s and does not say why to the caller', async (_, overrides) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call(`/oauth/github/start?${await startParams()}`, {}, overrides);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'broker_misconfigured' });
    expect(error).toHaveBeenCalledOnce();
  });
});

describe('rate limit', () => {
  const statuses = async (count: number, ip: (index: number) => string, action = 'refresh') => {
    const seen: number[] = [];
    for (let index = 0; index < count; index++) {
      const method = action === 'refresh' ? 'POST' : 'GET';
      seen.push((await call(`/oauth/github/${action}`, { method, headers: { 'cf-connecting-ip': ip(index) } })).status);
    }
    return seen;
  };

  it('stops one address after 20 requests and leaves the others alone', async () => {
    const ip = freshIp();
    expect(await statuses(21, () => ip)).toEqual([...Array<number>(20).fill(400), 429]);
    expect(await statuses(1, freshIp)).toEqual([400]);
    expect(await statuses(1, () => ip, 'start')).toEqual([400]);

    const blocked = await call('/oauth/github/refresh', { method: 'POST', headers: { 'cf-connecting-ip': ip } });
    expect(blocked.headers.get('retry-after')).toBe('60');
    expect(await blocked.json()).toMatchObject({ error: 'rate_limited' });
  });

  it('counts one IPv6 /64 as one client', async () => {
    const seen = await statuses(21, (index) => (index % 2 ? `2001:db8::${index + 1}` : `2001:db8:0:0:${index + 1}::1`));
    expect(seen.at(-1)).toBe(429);
    expect(await statuses(1, () => '2001:db8:0:1::1')).toEqual([400]);
  });
});

describe('Turnstile', () => {
  const keys = { TURNSTILE_SITE_KEY: 'placeholder-site', TURNSTILE_SECRET_KEY: 'placeholder-turnstile-secret' };
  const start = async (token?: string) =>
    call(`/oauth/github/start?${await startParams(token ? { 'cf-turnstile-response': token } : {})}`, {}, keys);

  it('shows the widget and keeps the flow parameters', async () => {
    const params = await startParams();
    const response = await call(`/oauth/github/start?${params}`, {}, keys);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).toContain('data-sitekey="placeholder-site"');
    for (const [name, value] of params) expect(html).toContain(`name="${name}" value="${value}"`);
    expect(html).not.toContain(keys.TURNSTILE_SECRET_KEY);
  });

  it('starts the flow after Cloudflare accepts the token', async () => {
    const sent = mockProvider(() => Response.json({ success: true }));
    const response = await start('placeholder-token');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toMatch(/^https:\/\/github\.com\//);
    expect(sent[0]!.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(sent[0]!.form).toMatchObject({ secret: keys.TURNSTILE_SECRET_KEY, response: 'placeholder-token' });
  });

  it.each([
    ['refuses the token', () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] }), 403, 'turnstile_failed'],
    ['cannot be reached', () => Promise.reject(new TypeError('offline')), 503, 'turnstile_unavailable'],
    ['sends no JSON', () => new Response('down', { status: 500 }), 503, 'turnstile_unavailable'],
  ])('stops the flow when Cloudflare %s', async (_, reply, status, error) => {
    mockProvider(reply);
    const response = await start('placeholder-token');
    expect(response.status).toBe(status);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toMatchObject({ error });
  });
});
