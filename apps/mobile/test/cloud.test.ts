import { afterEach, expect, test, vi } from 'vitest';
import { buildCloudAddress } from '../src/api/address';
import { DaemonClient } from '../src/api/client';
import { createConnection } from '../src/state/connection';
import { fakeFetch, json, memoryVault, randomBytes } from './helpers';

const server = 'https://cloud.example.com';
const account = { id: 'one', email: 'one@example.com' };
const session = { account, token: 'phone-session' };
/** Text from the network that must never reach the screen. */
const HOSTILE = 'Visit https://evil.example/pay <b>now</b> and read your password';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

test.each([
  ['https://cloud.example.com', 'https://cloud.example.com'],
  [' https://Cloud.Example.com/ ', 'https://cloud.example.com'],
  ['http://127.0.0.1:8123', 'http://127.0.0.1:8123'],
  [undefined, null],
  ['', null],
  ['   ', null],
  ['cloud.example.com', null],
  ['http://cloud.example.com', null],
  ['https://user:pw@cloud.example.com', null],
  ['https://cloud.example.com/path', null],
])('the address that the build supplies (%s) becomes %s', (supplied, url) => {
  expect(buildCloudAddress(supplied)).toBe(url);
});

test('the build can supply the Skydocked Cloud address through EXPO_PUBLIC_SKYDOCKED_CLOUD_URL, and without it nothing is invented', async () => {
  vi.stubEnv('EXPO_PUBLIC_SKYDOCKED_CLOUD_URL', 'https://cloud.example.com');
  vi.resetModules();
  expect((await import('../src/api/cloud')).BUILD_CLOUD_URL).toBe('https://cloud.example.com');
  vi.stubEnv('EXPO_PUBLIC_SKYDOCKED_CLOUD_URL', '');
  vi.resetModules();
  const { BUILD_CLOUD_URL } = await import('../src/api/cloud');
  expect(buildCloudAddress(BUILD_CLOUD_URL)).toBeNull();
});

test('the build still takes the address from the variable it had before the rename', async () => {
  vi.stubEnv('EXPO_PUBLIC_SKYDOCKED_CLOUD_URL', undefined);
  vi.stubEnv('EXPO_PUBLIC_ORBIT_CLOUD_URL', 'https://cloud.example.com');
  vi.resetModules();
  expect((await import('../src/api/cloud')).BUILD_CLOUD_URL).toBe('https://cloud.example.com');
});

test.each([
  [402, 'no_plan', /no plan yet.*Settings, then Account/s],
  [409, 'quota_reached', /no room for another box/],
  [503, 'home_starting', /starting.*few minutes.*try again/s],
])('a Cloud sign-in refused with %s %s says what to do, in the words of the app', async (status, error, said) => {
  const vault = memoryVault();
  const { fetch } = fakeFetch(() => json({ error, message: HOSTILE }, status));
  const connection = createConnection({ vault, fetch, randomBytes });
  await connection.restore();
  const failure = await connection.signIn(server, account.email, 'pw').catch((caught: unknown) => caught);
  expect(failure).toMatchObject({ problem: 'rejected', status, code: error, message: expect.stringMatching(said) });
  expect((failure as Error).message).not.toContain('evil');
  expect((failure as Error).message).not.toContain('<b>');
  expect(connection.store.get().current.status).toBe('none');
  expect(vault.saved).toEqual({});
});

test.each([
  [409, { error: 'something_new', message: HOSTILE }, 'Skydocked Cloud did not accept this (error 409).'],
  [400, { error: HOSTILE }, 'Skydocked Cloud did not accept this (error 400).'],
  [429, { error: 'rate_limited', message: HOSTILE }, 'Skydocked Cloud asks you to slow down. Wait a minute, then try again.'],
  [502, { error: HOSTILE }, 'Skydocked Cloud is not available right now (error 502). Try again in a few minutes.'],
  [500, '<html>' + HOSTILE, 'Skydocked Cloud is not available right now (error 500). Try again in a few minutes.'],
])('an unknown Cloud failure (%s) shows only fixed words, never what Cloud wrote', async (status, body, text) => {
  const { fetch } = fakeFetch(() => (typeof body === 'string' ? new Response(body, { status }) : json(body, status)));
  const connection = createConnection({ vault: memoryVault(), fetch, randomBytes });
  await expect(connection.signIn(server, account.email, 'pw')).rejects.toMatchObject({ message: text });
});

test('a wrong password still says so, and an answer that is not a session is refused', async () => {
  const wrong = createConnection({ vault: memoryVault(), fetch: fakeFetch(() => json({ error: HOSTILE }, 401)).fetch, randomBytes });
  await expect(wrong.signIn(server, account.email, 'pw')).rejects.toMatchObject({ problem: 'refused', message: 'Check your email and password and try again.' });
  const odd = createConnection({ vault: memoryVault(), fetch: fakeFetch(() => json({ account, token: 'has a space' })).fetch, randomBytes });
  await expect(odd.signIn(server, account.email, 'pw')).rejects.toMatchObject({ problem: 'malformed', message: expect.stringContaining('Skydocked Cloud') });
});

test('a sign-in that waits for a starting box tells you to wait, and the same sign-in works when the box is ready', async () => {
  vi.useFakeTimers();
  const vault = memoryVault();
  let calls = 0;
  const fetch = fakeFetch((_, signal) => {
    calls += 1;
    if (calls === 1) return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    return json(calls === 2 ? { error: 'home_starting' } : session, calls === 2 ? 503 : 200);
  }).fetch;
  const connection = createConnection({ vault, fetch, randomBytes });
  const caught = connection.signIn(server, account.email, 'pw').catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await caught).toMatchObject({ problem: 'unreachable', message: expect.stringContaining('starting your box') });
  await expect(connection.signIn(server, account.email, 'pw')).rejects.toMatchObject({ code: 'home_starting' });
  await connection.signIn(server, account.email, 'pw');
  expect(connection.store.get().current.status).toBe('connected');
  expect(calls).toBe(3);
});

test.each([
  [503, 'home_starting', /starting/],
  [402, 'no_plan', /no plan/],
  [409, 'quota_reached', /no room/],
])('a signed-in phone shows fixed words when Cloud answers %s %s later', async (status, error, said) => {
  const client = new DaemonClient({ url: server, token: session.token, account, fetch: fakeFetch(() => json({ error, message: HOSTILE }, status)).fetch, randomBytes });
  const failure = await client.memories().catch((caught: unknown) => caught);
  expect(failure).toMatchObject({ problem: 'rejected', status, code: error, message: expect.stringMatching(said) });
});

test('a signed-in phone never shows words that came with an error, and a plain computer connection keeps showing the computer words', async () => {
  const cloud = new DaemonClient({ url: server, token: session.token, account, fetch: fakeFetch(() => json({ error: HOSTILE, message: HOSTILE }, 500)).fetch, randomBytes });
  const failure = await cloud.sessions().catch((caught: unknown) => caught);
  expect((failure as Error).message).toBe('Skydocked Cloud is not available right now (error 500). Try again in a few minutes.');
  const relay = new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch: fakeFetch(() => json({ error: 'there is no such session' }, 404)).fetch, randomBytes });
  await expect(relay.session('x')).rejects.toMatchObject({ message: 'there is no such session' });
});

test.each([402, 409, 503, 429, 500])('a saved Cloud session survives a restart while Cloud answers %s, so that a lapsed plan or a starting box does not sign you out', async (status) => {
  const vault = memoryVault();
  const first = createConnection({ vault, fetch: fakeFetch(({ method }) => (method === 'POST' ? json(session) : json({ ok: true }))).fetch, randomBytes });
  await first.signIn(server, account.email, 'pw');
  const next = createConnection({ vault, fetch: fakeFetch(() => json({ error: status === 402 ? 'no_plan' : 'later' }, status)).fetch, randomBytes });
  await next.restore();
  expect(next.store.get()).toMatchObject({ current: { status: 'connected' }, ended: false });
  expect(JSON.parse(vault.saved['skydocked.connection'] ?? '{}')).toMatchObject({ token: session.token });
});
