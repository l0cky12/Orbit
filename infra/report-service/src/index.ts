import * as z from 'zod';
import { RequestError } from './errors';
import { type GitHubApp, type WaitUntil, createIssue, findIssue, readProgress } from './github';
import { enforceRateLimit } from './rate-limit';
import { Redis } from './redis';
import { parseReport, payloadHash } from './report';
import { looksPrivate } from '../../../app/src/core/bug-report';
import { renderIssue } from './issue';
import { begin, finish, issueNumber, readPrivatePart, release, savePrivatePart, take } from './store';

/** The environment variables. Vercel sets the two of the database when you connect it. */
export interface Settings {
  GITHUB_APP_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  /** Issues that the service files for all clients together in one hour. */
  GLOBAL_LIMIT_PER_HOUR?: string;
  KV_REST_API_URL?: string;
  KV_REST_API_TOKEN?: string;
}

interface Service {
  app: GitHubApp;
  redis: Redis;
  globalLimit: number;
  waitUntil: WaitUntil;
}

/** A log of 256 KiB in which JSON escapes every character, and the other fields. */
const MAX_BODY_BYTES = 600 * 1024;
const HOUR_MS = 60 * 60 * 1000;
/** The clock of GitHub can be behind the clock of Vercel. */
const CLOCK_SLACK_MS = 60_000;

const STATUS = '/v1/reports/';
const PRIVATE_PARTS = '/v1/private/';

function readSettings(settings: Settings): Omit<Service, 'waitUntil'> {
  const { GITHUB_APP_ID: appId = '', GITHUB_APP_INSTALLATION_ID: installationId = '', GITHUB_APP_PRIVATE_KEY: privateKey = '' } = settings;
  const { KV_REST_API_URL: url = '', KV_REST_API_TOKEN: token = '' } = settings;
  const globalLimit = Number(settings.GLOBAL_LIMIT_PER_HOUR ?? '100');
  const valid =
    /^[\w-]{1,64}$/.test(appId) &&
    /^\d{1,20}$/.test(installationId) &&
    privateKey.trim().startsWith('-----BEGIN PRIVATE KEY-----') &&
    URL.canParse(url) &&
    token !== '' &&
    Number.isInteger(globalLimit) &&
    globalLimit > 0;
  if (!valid) throw new RequestError(503, 'service_misconfigured');
  return { app: { appId, installationId, privateKey }, redis: new Redis(url, token), globalLimit };
}

async function readJson(request: Request): Promise<unknown> {
  // A web page cannot send this content type to another origin without a CORS preflight, which this service never allows.
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError(400, 'unsupported_media_type');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new RequestError(400, 'report_too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new RequestError(400, 'invalid_json');
  }
}

async function submit(request: Request, { app, redis, globalLimit, waitUntil }: Service): Promise<Response> {
  await enforceRateLimit(redis, 'send', request);
  const report = parseReport(await readJson(request));
  if (looksPrivate(report.description) || looksPrivate(report.steps ?? '')) throw new RequestError(422, 'suspected_secret');

  const { id, email, log } = report;
  const begun = await begin(redis, id, await payloadHash(report), Date.now());
  if (begun.state === 'done') return Response.json({ number: begun.number }, { status: 200 });
  if (begun.state === 'conflict') throw new RequestError(409, 'id_conflict');
  if (begun.state === 'pending') throw new RequestError(409, 'report_pending', { 'retry-after': '60' });
  const { claim } = begun;
  if (begun.state === 'recheck') {
    const number = await findIssue(app, id, claim.startedAt - CLOCK_SLACK_MS, waitUntil);
    if (number === 'unknown') throw new RequestError(409, 'report_uncertain');
    if (number !== 'absent') {
      await finish(redis, id, claim, number);
      return Response.json({ number });
    }
    // The list is complete and a minute has passed, so the first attempt made no issue.
  }

  const hasPrivatePart = email !== undefined || log !== undefined;
  try {
    const budget = await take(redis, 'issues', globalLimit, HOUR_MS, Date.now());
    if (!budget.ok) throw new RequestError(429, 'rate_limited', { 'retry-after': String(budget.retryAfter) });
    if (hasPrivatePart) await savePrivatePart(redis, claim.token, { email, log });
  } catch (error) {
    await release(redis, id, claim);
    throw error;
  }
  const link = hasPrivatePart ? `${new URL(request.url).origin}${PRIVATE_PARTS}${claim.token}` : undefined;
  const outcome = await createIssue(app, renderIssue(report, link), waitUntil);
  if (outcome === 'notCreated') {
    await release(redis, id, claim);
    throw new RequestError(503, 'github_unavailable');
  }
  if (outcome === 'maybeCreated') throw new RequestError(409, 'report_uncertain');
  await finish(redis, id, claim, outcome.number);
  return Response.json({ number: outcome.number }, { status: 201 });
}

/** The random id proves who asks, because only the sender has it. */
async function status(request: Request, { app, redis, waitUntil }: Service): Promise<Response> {
  await enforceRateLimit(redis, 'read', request);
  const id = z.uuidv4().safeParse(new URL(request.url).pathname.slice(STATUS.length).toLowerCase());
  const number = id.success ? await issueNumber(redis, id.data) : undefined;
  if (number === undefined) throw new RequestError(404, 'not_found');
  const progress = await readProgress(app, number, waitUntil);
  if (!progress) throw new RequestError(503, 'github_unavailable');
  return Response.json({ number, progress });
}

/** The link in the private issue opens this page. Plain text, because the log comes from outside. */
async function showPrivatePart(request: Request, { redis }: Service): Promise<Response> {
  await enforceRateLimit(redis, 'read', request);
  const token = new URL(request.url).pathname.slice(PRIVATE_PARTS.length);
  const part = /^[0-9a-f]{64}$/.test(token) ? await readPrivatePart(redis, token) : undefined;
  if (!part) throw new RequestError(404, 'not_found');
  const text = [part.email && `Reply to: ${part.email}`, part.log].filter(Boolean).join('\n\n');
  return new Response(text, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-security-policy': "default-src 'none'; sandbox",
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
    },
  });
}

/** A cron job in vercel.json calls this each day, because Upstash deletes a free database that nobody uses. The limit uses it. */
async function health(request: Request, { redis }: Service): Promise<Response> {
  await enforceRateLimit(redis, 'read', request);
  return Response.json({ status: 'ok' });
}

const ROUTES = new Map([
  ['/health', { method: 'GET', handle: health }],
  ['/v1/reports', { method: 'POST', handle: submit }],
]);

function findRoute(path: string) {
  if (path.startsWith(STATUS)) return { method: 'GET', handle: status };
  if (path.startsWith(PRIVATE_PARTS)) return { method: 'GET', handle: showPrivatePart };
  return ROUTES.get(path);
}

async function route(request: Request, settings: Settings, waitUntil: WaitUntil): Promise<Response> {
  const match = findRoute(new URL(request.url).pathname);
  if (!match) throw new RequestError(404, 'not_found');
  if (request.method !== match.method) throw new RequestError(405, 'method_not_allowed', { allow: match.method });
  return match.handle(request, { ...readSettings(settings), waitUntil });
}

function errorResponse(error: unknown): Response {
  if (!(error instanceof RequestError)) {
    console.error({ event: 'unexpected_error', name: error instanceof Error ? error.name : typeof error });
    return Response.json({ error: 'unavailable' }, { status: 503 });
  }
  const { status, code, headers } = error;
  if (status === 503) console.error({ event: code });
  return Response.json({ error: code }, { status, headers });
}

export async function handle(request: Request, settings: Settings, waitUntil: WaitUntil): Promise<Response> {
  const delivery = route(request, settings, waitUntil).catch(errorResponse);
  // Save the issue number even if the desktop disconnects while GitHub is answering.
  waitUntil(delivery);
  const response = await delivery;
  response.headers.set('cache-control', 'no-store');
  response.headers.set('x-content-type-options', 'nosniff');
  return response;
}
