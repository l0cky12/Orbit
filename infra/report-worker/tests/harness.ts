import { env as bindings } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import worker, { type Env } from '../src/index';

export const ID = '3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10';
export const APP_ID = '12345';
export const INSTALLATION_ID = '678';
export const TOKEN = 'ghs_placeholderinstallationtoken';

const pair = (await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair;
const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
export const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;

const baseEnv = (): Env => ({
  GITHUB_APP_ID: APP_ID,
  GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
  GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
  GLOBAL_LIMIT_PER_HOUR: '100',
  RATE_LIMITER: (bindings as unknown as Env).RATE_LIMITER,
  READ_LIMITER: (bindings as unknown as Env).READ_LIMITER,
  REPORT_PRIVATE_PARTS: (bindings as unknown as Env).REPORT_PRIVATE_PARTS,
  REPORT_RECORDS: (bindings as unknown as Env).REPORT_RECORDS,
  REPORT_BUDGET: (bindings as unknown as Env).REPORT_BUDGET,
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
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2031, 0, 1) + ++hours * 3_600_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

export async function call(path: string, init: RequestInit<IncomingRequestCfProperties> = {}, overrides: Partial<Env> = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', freshIp());
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://report.example.com${path}`, { ...init, headers });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, { ...baseEnv(), ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export const send = (body: unknown, headers: Record<string, string> = {}, overrides: Partial<Env> = {}) =>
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

export function fakeGitHub(): GitHub {
  const github: GitHub = { sent: [], issues: [], onIssue: () => {}, onToken: () => {}, loseRevoke: false, refuseList: false };
  let issueReply: (issue: Issue) => Reply | Promise<Reply> = () => 'create';
  let tokenReply: () => Response = () => Response.json({ token: TOKEN, permissions: { issues: 'write' } }, { status: 201 });
  github.onIssue = (handler) => void (issueReply = handler);
  github.onToken = (handler) => void (tokenReply = handler);

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init);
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
