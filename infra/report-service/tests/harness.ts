import type { webcrypto } from 'node:crypto';
import { afterAll, afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import { handle, type Settings } from '../src/index';
import { memoryRedis, REDIS_TOKEN, startUpstash } from './upstash';

export const ID = '3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10';
export const APP_ID = '12345';
export const INSTALLATION_ID = '678';
export const TOKEN = 'ghs_placeholderinstallationtoken';

const pair = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as webcrypto.CryptoKeyPair;
const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
export const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;

export const upstash = await startUpstash(memoryRedis());
afterAll(() => upstash.close());
afterEach(() => {
  upstash.refuse = () => false;
});

const baseSettings = (): Settings => ({
  GITHUB_APP_ID: APP_ID,
  GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
  GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
  KV_REST_API_URL: upstash.url,
  KV_REST_API_TOKEN: REDIS_TOKEN,
});

let clients = 0;
export const freshIp = () => `198.51.${Math.floor(++clients / 256)}.${clients % 256}`;

let ids = 0;
export const freshId = () => `abcdef00-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
export const report = { id: ID, description: 'The daemon stops when I close the lid.' };
export const newReport = () => ({ ...report, id: freshId() });
export const withId = (id: string, change: object = {}) => ({ ...report, ...change, id });

let hours = 0;
export function useOwnHour() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2031, 0, 1) + ++hours * 7_200_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

export async function call(path: string, init: RequestInit = {}, overrides: Settings = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('x-real-ip')) headers.set('x-real-ip', freshIp());
  const request = new Request(`https://report.example.com${path}`, { ...init, headers });
  const background: Promise<unknown>[] = [];
  const response = await handle(request, { ...baseSettings(), ...overrides }, (work) => void background.push(work));
  for (const work of background) await work;
  return response;
}

export const send = (body: unknown, headers: Record<string, string> = {}, overrides: Settings = {}) =>
  call(
    '/v1/reports',
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) },
    overrides,
  );

export interface Sent {
  method: string;
  path: string;
  authorization: string;
  body: any;
  headers: Headers;
  redirect: string;
}

export interface Issue {
  number: number;
  title: string;
  body: string;
  state?: string;
  state_reason?: string;
  labels?: { name: string }[];
}

type Reply = 'create' | 'lose' | Response;

export interface GitHub {
  sent: Sent[];
  issues: Issue[];
  onIssue: (handler: (issue: Issue) => Reply | Promise<Reply>) => void;
  onToken: (handler: () => Response) => void;
  loseRevoke: boolean;
  /** GitHub answers 500 to a list. */
  refuseList: boolean;
}

const b64urlBytes = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));

async function checkAppJwt(authorization: string): Promise<boolean> {
  const [head, payload, signature] = authorization.replace('Bearer ', '').split('.');
  if (!head || !payload || !signature) return false;
  const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, b64urlBytes(signature), new TextEncoder().encode(`${head}.${payload}`));
  const { alg } = JSON.parse(new TextDecoder().decode(b64urlBytes(head)));
  const { iss, iat, exp } = JSON.parse(new TextDecoder().decode(b64urlBytes(payload)));
  const now = Date.now() / 1000;
  return verified && alg === 'RS256' && iss === APP_ID && iat <= now && exp > now && exp - iat <= 600;
}

const realFetch = globalThis.fetch;

export function fakeGitHub(): GitHub {
  const github: GitHub = { sent: [], issues: [], onIssue: () => {}, onToken: () => {}, loseRevoke: false, refuseList: false };
  let issueReply: (issue: Issue) => Reply | Promise<Reply> = () => 'create';
  let tokenReply: () => Response = () => Response.json({ token: TOKEN, permissions: { issues: 'write' } }, { status: 201 });
  github.onIssue = (handler) => void (issueReply = handler);
  github.onToken = (handler) => void (tokenReply = handler);

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).startsWith(upstash.url)) return realFetch(input, init);
    const request = new Request(input, init);
    const url = new URL(request.url);
    const text = await request.text();
    const authorization = request.headers.get('authorization') ?? '';
    github.sent.push({ method: request.method, path: url.pathname + url.search, authorization, body: text ? JSON.parse(text) : null, headers: request.headers, redirect: request.redirect });
    if (url.origin !== 'https://api.github.com') throw new Error(`unexpected host ${url.origin}`);
    const signedIn = authorization === `Bearer ${TOKEN}`;
    if (request.method === 'GET') {
      if (!signedIn) return new Response('{"message":"Not Found"}', { status: 404 });
      if (url.pathname === '/repos/l0cky12/Skydocked-reports/issues') return github.refuseList ? new Response(null, { status: 500 }) : Response.json(github.issues);
      const one = github.issues.find(({ number }) => url.pathname === `/repos/l0cky12/Skydocked-reports/issues/${number}`);
      return one ? Response.json({ state: 'open', labels: [], ...one }) : new Response(null, { status: 404 });
    }

    if (request.method === 'POST' && url.pathname === `/app/installations/${INSTALLATION_ID}/access_tokens`) {
      return (await checkAppJwt(authorization)) ? tokenReply() : new Response(null, { status: 401 });
    }
    if (request.method === 'DELETE' && url.pathname === '/installation/token') {
      if (github.loseRevoke) throw new TypeError('network lost');
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && url.pathname === '/repos/l0cky12/Skydocked-reports/issues') {
      if (authorization !== `Bearer ${TOKEN}`) return new Response(null, { status: 401 });
      const issue = { number: 100 + github.issues.length, title: JSON.parse(text).title, body: JSON.parse(text).body };
      const reply = await issueReply(issue);
      if (reply === 'create' || reply === 'lose') github.issues.push(issue);
      if (reply === 'lose') throw new TypeError('network lost');
      return reply === 'create' ? Response.json({ number: issue.number }, { status: 201 }) : reply;
    }
    throw new Error(`unexpected request ${request.method} ${url.pathname}`);
  });
  onTestFinished(() => spy.mockRestore());
  return github;
}
