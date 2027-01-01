import { describe, expect, it } from 'vitest';
import { challengeFor, isReturnTarget } from '../src/flow';
import { APP_STATE, call, createApp, startFlow, startParams } from './harness';

describe('GET /oauth/:provider/start', () => {
  it.each([
    ['google', 'https://accounts.google.com/o/oauth2/v2/auth', 'google-id', { access_type: 'offline', prompt: 'consent' }],
    ['github', 'https://github.com/login/oauth/authorize', 'github-id', { prompt: 'select_account' }],
    ['slack', 'https://slack.com/oauth/v2_user/authorize', 'slack-id', {}],
    ['linear', 'https://linear.app/oauth/authorize', 'linear-id', { scope: 'read,write', prompt: 'consent' }],
  ])('sends the browser to %s with a PKCE challenge', async (provider, endpoint, clientId, extra) => {
    const { response, authorize } = await startFlow(provider);

    expect(response.status).toBe(302);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(`${authorize.origin}${authorize.pathname}`).toBe(endpoint);
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: `https://oauth.example.com/oauth/${provider}/callback`,
      code_challenge_method: 'S256',
      ...extra,
    });
    if (provider === 'github') expect(authorize.searchParams.has('scope')).toBe(false);
    else expect(authorize.searchParams.get('scope')).toBeTruthy();
  });

  it('matches the S256 example in RFC 7636, appendix B', async () => {
    expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('keeps the verifier in an HttpOnly cookie and out of the URL', async () => {
    const { authorize, setCookie, verifier, state } = await startFlow('github');

    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(authorize.searchParams.get('code_challenge')).toBe(await challengeFor(verifier));
    expect(setCookie).toMatch(/^__Host-orbit_oauth_[\w-]{16}=/);
    expect(setCookie.split('; ').slice(1)).toEqual(['Path=/', 'Max-Age=600', 'HttpOnly', 'Secure', 'SameSite=Lax']);
    expect(authorize.href).not.toContain(verifier);
    expect(atob(state.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/'))).not.toContain(verifier);
  });

  it('makes a new verifier and cookie for each flow', async () => {
    const [first, second] = [await startFlow('github'), await startFlow('github')];
    expect(first.verifier).not.toBe(second.verifier);
    expect(first.cookie.split('=')[0]).not.toBe(second.cookie.split('=')[0]);
  });

  it.each([
    'skydocked://oauth/callback',
    'orbit://oauth/callback',
    'http://127.0.0.1:1024/oauth/callback',
    'http://127.0.0.1:65535/oauth/callback',
    'http://[::1]:49152/oauth/callback',
    'http://localhost:8080/oauth/callback',
  ])('accepts the return target %s', (target) => {
    expect(isReturnTarget(target)).toBe(true);
  });

  it.each([
    '',
    'https://evil.example/oauth/callback',
    'http://evil.example:8080/oauth/callback',
    'http://127.0.0.1.evil.example:8080/oauth/callback',
    'http://localhost.evil.example:8080/oauth/callback',
    'http://127.0.0.1:8080@evil.example/oauth/callback',
    'http://evil.example#@127.0.0.1:8080/oauth/callback',
    'http://evil.example\\@127.0.0.1:8080/oauth/callback',
    'https://127.0.0.1:8080/oauth/callback',
    'http://127.0.0.1/oauth/callback',
    'http://127.0.0.1:80/oauth/callback',
    'http://127.0.0.1:65536/oauth/callback',
    'http://127.0.0.1:8080/oauth/callback/../../steal',
    'http://127.0.0.1:8080/oauth/callback?next=https://evil.example',
    'http://127.0.0.1:8080/other',
    'http://127.0.0.2:8080/oauth/callback',
    'http://0x7f000001:8080/oauth/callback',
    'http://0.0.0.0:8080/oauth/callback',
    'orbit://oauth/callback#fragment',
    'orbit://evil/callback',
    'ORBIT://oauth/callback',
    'orbit-evil://oauth/callback',
    'javascript:alert(1)',
    '//evil.example/oauth/callback',
    ' orbit://oauth/callback',
    'orbit://oauth/callback\n',
    'orbit://oauth/callback\r\nset-cookie: a=b',
  ])('refuses the return target %j', async (target) => {
    const response = await call(`/oauth/github/start?${await startParams({ return_to: target })}`);
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('refuses a repeated return target', async () => {
    const params = await startParams();
    params.append('return_to', 'https://evil.example/');
    expect((await call(`/oauth/github/start?${params}`)).status).toBe(400);
  });

  it.each([
    ['app_state', 'too-short'],
    ['app_state', `${APP_STATE}<script>`],
    ['app_key', 'not-a-key'],
    ['app_key', `B${'A'.repeat(86)}`],
  ])('refuses the %s %s', async (name, value) => {
    expect((await call(`/oauth/github/start?${await startParams({ [name]: value })}`)).status).toBe(400);
  });

  it('refuses an app key that is cut short', async () => {
    const { key } = await createApp();
    expect((await call(`/oauth/github/start?${await startParams({ app_key: key.slice(0, -1) })}`)).status).toBe(400);
  });
});
