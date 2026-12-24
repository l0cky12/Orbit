import { env as bindings } from 'cloudflare:workers';
import { base64url, compactDecrypt } from 'jose';
import { onTestFinished, vi } from 'vitest';
import type { Env } from '../src/config';
import worker from '../src/index';

export const ORIGIN = 'https://oauth.example.com';
export const APP_STATE = 'placeholder-app-state-0123456789';

export const env: Env = {
  PUBLIC_ORIGIN: ORIGIN,
  STATE_SIGNING_KEY: 'placeholder-signing-key-0123456789abcdef',
  RATE_LIMITER: (bindings as unknown as Env).RATE_LIMITER,
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-placeholder-secret',
  GITHUB_CLIENT_ID: 'github-id',
  GITHUB_CLIENT_SECRET: 'github-placeholder-secret',
  SLACK_CLIENT_ID: 'slack-id',
  SLACK_CLIENT_SECRET: 'slack-placeholder-secret',
  LINEAR_CLIENT_ID: 'linear-id',
  LINEAR_CLIENT_SECRET: 'linear-placeholder-secret',
};

let clients = 0;
/** A new address for each request keeps the real rate limiter out of tests that are not about it. */
export const freshIp = () => `198.51.${Math.floor(++clients / 256)}.${clients % 256}`;

export async function call(path: string, init: RequestInit<IncomingRequestCfProperties> = {}, overrides: Partial<Env> = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', freshIp());
  const request = new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}${path}`, { ...init, headers });
  return worker.fetch(request, { ...env, ...overrides });
}

export interface Sent {
  url: string;
  headers: Headers;
  redirect: string;
  form: Record<string, string>;
}

/** Replaces the network. Returns every request that the broker sent out. */
export function mockProvider(reply: () => Response | Promise<Response>): Sent[] {
  const sent: Sent[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    sent.push({
      url: request.url,
      headers: request.headers,
      redirect: request.redirect,
      form: Object.fromEntries(new URLSearchParams(await request.text())),
    });
    return reply();
  });
  onTestFinished(() => spy.mockRestore());
  return sent;
}

export async function createApp() {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const point = (await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer;
  return {
    key: base64url.encode(new Uint8Array(point)),
    async open(sealed: string): Promise<unknown> {
      const { plaintext } = await compactDecrypt(sealed, keys.privateKey);
      return JSON.parse(new TextDecoder().decode(plaintext));
    },
  };
}

export async function startParams(overrides: Record<string, string> = {}): Promise<URLSearchParams> {
  const appKey = overrides.app_key ?? (await createApp()).key;
  return new URLSearchParams({ return_to: 'orbit://oauth/callback', app_state: APP_STATE, ...overrides, app_key: appKey });
}

export async function startFlow(provider: string, overrides: Record<string, string> = {}) {
  const response = await call(`/oauth/${provider}/start?${await startParams(overrides)}`);
  const authorize = new URL(response.headers.get('location')!);
  const setCookie = response.headers.get('set-cookie')!;
  const cookie = setCookie.split(';')[0]!;
  return { response, authorize, setCookie, cookie, verifier: cookie.split('=')[1]!, state: authorize.searchParams.get('state')! };
}

export const callback = (provider: string, cookie: string, params: Record<string, string>) =>
  call(`/oauth/${provider}/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
