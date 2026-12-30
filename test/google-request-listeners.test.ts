import { getEventListeners } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { onTestFinished, vi, describe, it } from 'vitest';
import type { Config } from '../src/config.js';
import { GoogleApps, GoogleRequestFailed, GoogleSignInFailed } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { EncryptedFileKeychain } from '../src/keychain.js';
import type { McpServers } from '../src/mcp.js';
import { Secrets } from '../src/secrets.js';
import { makeHome } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';

const HOUR = 60 * 60_000;
const LIST = { api: 'gmail', path: '/users/me/messages' } as const;
const listeners = (signal: AbortSignal) => getEventListeners(signal, 'abort').length;

async function signedIn() {
  const google = await MockGoogle.start();
  google.answers['GET /gmail/users/me/messages'] = { messages: [] };
  const home = makeHome({}, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret });
  const vault = new EncryptedFileKeychain(home.path);
  const mcp = { replace: () => {}, remove: () => {}, ownedBy: () => true } as unknown as McpServers;
  const apps = new GoogleApps({
    config: { home: home.path, googleKeepAliveDays: 0 } as Config,
    mcp,
    secrets: new Secrets({}),
    log: { info: () => {}, error: () => {} },
    client: CLIENT,
    urls: google.urls,
    openVault: async () => vault,
    isTaken: () => false,
  });
  apps.start('http://127.0.0.1:1');
  onTestFinished(() => apps.close());
  const { login } = apps.startLogin({ service: 'gmail' });
  const answer = await fetch(login?.url ?? '', { redirect: 'manual' });
  await apps.finishLogin(new URL(answer.headers.get('location') ?? '').searchParams);
  google.requests.length = 0;
  return { apps, google };
}

describe('the abort listeners of Google requests', () => {
  it('leaves none on the signal of the caller after requests that succeed or fail', async ({ expect }) => {
    const { apps, google } = await signedIn();
    const signal = new AbortController().signal;
    const ask = apps.requestsFor('gmail', ANA.sub, signal);
    for (let call = 0; call < 20; call++) await ask(LIST);
    expect(listeners(signal)).toBe(0);
    await expect(ask({ ...LIST, path: '/users/me/missing' })).rejects.toBeInstanceOf(GoogleRequestFailed);
    google.dropAccessTokens();
    await ask(LIST);
    expect(listeners(signal)).toBe(0);
    expect(google.requests).toHaveLength(22);
  });

  it('leaves none after a sign-in that fails', async ({ expect }) => {
    const { apps, google } = await signedIn();
    const signal = new AbortController().signal;
    const ask = apps.requestsFor('gmail', ANA.sub, signal);
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 2 * HOUR);
    google.live.clear();
    await expect(ask(LIST)).rejects.toBeInstanceOf(GoogleSignInFailed);
    expect(listeners(signal)).toBe(0);
    expect(google.requests).toEqual([]);
  });

  it('sends nothing when the signal is already aborted, and keeps the reason', async ({ expect }) => {
    const { apps, google } = await signedIn();
    for (const reason of [new Error('stopped before it began'), new DOMException('Stopped', 'AbortError'), 'cancelled']) {
      const signal = AbortSignal.abort(reason);
      const error = await apps.requestsFor('gmail', ANA.sub, signal)(LIST).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GoogleSignInFailed);
      expect((error as GoogleSignInFailed).cause).toBe(reason);
      expect(listeners(signal)).toBe(0);
    }
    expect(google.requests).toEqual([]);
    expect(google.refreshes).toEqual([]);
  });

  it('stops waiting for a slow sign-in when the signal aborts, sends nothing and leaves no late rejection', async ({ expect }) => {
    const { apps, google } = await signedIn();
    const controller = new AbortController();
    const ask = apps.requestsFor('gmail', ANA.sub, controller.signal);
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 2 * HOUR);
    let release = () => {};
    google.tokenGate = new Promise((resolve) => (release = resolve));
    google.live.clear();
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    onTestFinished(() => void process.off('unhandledRejection', note));

    const waiting = ask(LIST).catch((caught: unknown) => caught);
    await vi.waitFor(() => expect(google.refreshes).toHaveLength(1));
    expect(listeners(controller.signal)).toBe(1);
    const reason = new Error('the caller gave up');
    controller.abort(reason);
    const error = await waiting;
    expect(error).toBeInstanceOf(GoogleSignInFailed);
    expect((error as GoogleSignInFailed).cause).toBe(reason);

    release();
    for (let wait = 0; wait < 5; wait++) await turn();
    expect(unhandled).toEqual([]);
    expect(google.requests).toEqual([]);
    expect(google.refreshes).toHaveLength(1);
    expect(listeners(controller.signal)).toBe(0);
  });
});
