import { SignJWT, UnsecuredJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_STATE, call, callback, createApp, env, mockProvider, startFlow } from './harness';

const TOKEN = { access_token: 'placeholder-access', refresh_token: 'placeholder-refresh', expires_in: 3600, token_type: 'bearer' };
const granted = () => Response.json(TOKEN);

const landing = (response: Response) => {
  expect(response.status).toBe(302);
  const location = response.headers.get('location')!;
  const [target, query] = location.split('?');
  return { location, target, params: Object.fromEntries(new URLSearchParams(query)) };
};

afterEach(() => vi.useRealTimers());

describe('GET /oauth/:provider/callback', () => {
  it.each([
    ['google', 'https://oauth2.googleapis.com/token'],
    ['github', 'https://github.com/login/oauth/access_token'],
    ['slack', 'https://slack.com/api/oauth.v2.user.access'],
    ['linear', 'https://api.linear.app/oauth/token'],
  ])('exchanges the code at %s with the secret and the verifier', async (provider, tokenUrl) => {
    const sent = mockProvider(granted);
    const { cookie, state, verifier } = await startFlow(provider);
    landing(await callback(provider, cookie, { code: 'placeholder-code', state }));

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(tokenUrl);
    expect(sent[0]!.redirect).toBe('manual');
    expect(sent[0]!.headers.get('accept')).toBe('application/json');
    expect(sent[0]!.form).toEqual({
      grant_type: 'authorization_code',
      client_id: `${provider}-id`,
      client_secret: `${provider}-placeholder-secret`,
      code: 'placeholder-code',
      code_verifier: verifier,
      redirect_uri: `https://oauth.example.com/oauth/${provider}/callback`,
    });
  });

  it.each(['orbit://oauth/callback', 'http://127.0.0.1:49152/oauth/callback'])('returns tokens to %s that only the app can read', async (returnTo) => {
    mockProvider(granted);
    const app = await createApp();
    const { cookie, state, verifier } = await startFlow('github', { app_key: app.key, return_to: returnTo });
    const response = await callback('github', cookie, { code: 'placeholder-code', state });

    const { location, target, params } = landing(response);
    expect(target).toBe(returnTo);
    expect(params).toEqual({ provider: 'github', state: APP_STATE, tokens: expect.any(String) });
    expect(await app.open(params.tokens!)).toEqual({ provider: 'github', token: TOKEN });
    await expect((await createApp()).open(params.tokens!)).rejects.toThrow();

    const exposed = [location, ...response.headers].join('\n');
    for (const secret of [env.GITHUB_CLIENT_SECRET!, env.STATE_SIGNING_KEY, TOKEN.access_token, TOKEN.refresh_token, verifier]) {
      expect(exposed).not.toContain(secret);
    }
    expect(response.headers.get('set-cookie')).toMatch(new RegExp(`^${cookie.split('=')[0]}=; Path=/; Max-Age=0;`));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('completes two flows that are open in one browser', async () => {
    mockProvider(granted);
    const [first, second] = [await startFlow('github'), await startFlow('linear')];
    const cookies = `${first.cookie}; ${second.cookie}`;
    expect(landing(await callback('github', cookies, { code: 'a', state: first.state })).params.tokens).toBeTruthy();
    expect(landing(await callback('linear', cookies, { code: 'b', state: second.state })).params.tokens).toBeTruthy();
  });

  it('reports a sign-in that the user cancelled without a token request', async () => {
    const sent = mockProvider(granted);
    const { cookie, state } = await startFlow('google');
    const { params } = landing(await callback('google', cookie, { error: 'access_denied', state }));
    expect(params).toEqual({ provider: 'google', state: APP_STATE, error: 'access_denied' });
    expect(sent).toHaveLength(0);
  });

  it('replaces provider error text that is not a plain code', async () => {
    const { cookie, state } = await startFlow('google');
    const { params } = landing(await callback('google', cookie, { error: '<b>call this number</b>', state }));
    expect(params.error).toBe('provider_error');
  });

  it.each([
    ['a GitHub error with status 200', () => Response.json({ error: 'bad_verification_code' }), 'bad_verification_code'],
    ['a Slack error with status 200', () => Response.json({ ok: false, error: 'invalid_code' }), 'invalid_code'],
    ['a standard error', () => Response.json({ error: 'invalid_grant' }, { status: 400 }), 'invalid_grant'],
    ['a reply without a token', () => Response.json({ ok: true }), 'provider_error'],
    ['a server error', () => new Response('down', { status: 503 }), 'provider_unavailable'],
    ['a redirect', () => new Response(null, { status: 307, headers: { location: 'https://evil.example' } }), 'provider_unavailable'],
    ['a network failure', () => Promise.reject(new TypeError('offline')), 'provider_unavailable'],
  ])('sends the app an error code after %s', async (_, reply, error) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sent = mockProvider(reply);
    const { cookie, state, verifier } = await startFlow('github');
    const { params } = landing(await callback('github', cookie, { code: 'placeholder-code', state }));

    expect(params).toEqual({ provider: 'github', state: APP_STATE, error });
    expect(sent).toHaveLength(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(error);
    for (const secret of [env.GITHUB_CLIENT_SECRET!, 'placeholder-code', verifier, state]) expect(logged).not.toContain(secret);
  });
});

describe('state checks', () => {
  const refused = async (response: Response, error: string) => {
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toMatchObject({ error });
  };
  const claims = (state: string) => JSON.parse(atob(state.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')));
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

  it('refuses a state with a changed return target', async () => {
    const sent = mockProvider(granted);
    const { cookie, state } = await startFlow('github');
    const [header, , signature] = state.split('.');
    const forged = `${header}.${encode({ ...claims(state), returnTo: 'https://evil.example' })}.${signature}`;
    await refused(await callback('github', cookie, { code: 'a', state: forged }), 'invalid_state');
    expect(sent).toHaveLength(0);
  });

  it('refuses a missing, unsigned, cut or foreign state', async () => {
    const { cookie, state } = await startFlow('github');
    const foreignKey = new TextEncoder().encode('another-placeholder-key-0123456789abcdef');
    const forgeries = [
      '',
      'not-a-token',
      state.slice(0, -4),
      `${state.split('.').slice(0, 2).join('.')}.`,
      new UnsecuredJWT(claims(state)).encode(),
      await new SignJWT(claims(state)).setProtectedHeader({ alg: 'HS256', typ: 'orbit-oauth-state+jwt' }).sign(foreignKey),
    ];
    for (const forged of forgeries) await refused(await callback('github', cookie, { code: 'a', state: forged }), 'invalid_state');
  });

  it('refuses a token that the same key signed for another purpose', async () => {
    const { cookie, state } = await startFlow('github');
    const key = new TextEncoder().encode(env.STATE_SIGNING_KEY);
    const other = await new SignJWT(claims(state)).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key);
    await refused(await callback('github', cookie, { code: 'a', state: other }), 'invalid_state');
  });

  it('refuses a state from another provider', async () => {
    const { cookie, state } = await startFlow('github');
    await refused(await callback('google', cookie, { code: 'a', state }), 'invalid_state');
  });

  it('accepts a state for 10 minutes and then refuses it', async () => {
    mockProvider(granted);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
    const { cookie, state } = await startFlow('github');
    vi.setSystemTime(new Date('2026-12-23T12:09:59Z'));
    landing(await callback('github', cookie, { code: 'a', state }));
    vi.setSystemTime(new Date('2026-12-23T12:10:01Z'));
    await refused(await callback('github', cookie, { code: 'a', state }), 'state_expired');
  });

  it('refuses a callback in a browser that did not start the flow', async () => {
    const sent = mockProvider(granted);
    const [victim, attacker] = [await startFlow('github'), await startFlow('github')];
    const name = attacker.cookie.split('=')[0];
    const cookies = ['', victim.cookie, `${name}=${victim.verifier}`, `${name}=`];
    for (const cookie of cookies) await refused(await callback('github', cookie, { code: 'a', state: attacker.state }), 'wrong_browser');
    await refused(await call(`/oauth/github/callback?code=a&state=${attacker.state}`), 'wrong_browser');
    expect(sent).toHaveLength(0);
  });
});
