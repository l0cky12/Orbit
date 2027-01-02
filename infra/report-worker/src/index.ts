import * as z from 'zod';
import { RequestError } from './errors';
import { type GitHubApp, createIssue, findIssue, readProgress } from './github';
import { enforceRateLimit } from './rate-limit';
import { parseReport, payloadHash } from './report';
import { looksPrivate } from '../../../app/src/core/bug-report';
import { renderIssue } from './issue';
import type { Begin, ReportBudget, ReportPrivatePart, ReportRecord } from './store';

export { ReportBudget, ReportPrivatePart, ReportRecord } from './store';

export interface Env {
  GITHUB_APP_ID: string;
  GITHUB_APP_INSTALLATION_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
  GLOBAL_LIMIT_PER_HOUR: string;
  RATE_LIMITER: RateLimit;
  READ_LIMITER: RateLimit;
  REPORT_RECORDS: DurableObjectNamespace<ReportRecord>;
  REPORT_PRIVATE_PARTS: DurableObjectNamespace<ReportPrivatePart>;
  REPORT_BUDGET: DurableObjectNamespace<ReportBudget>;
}

/** A log of 256 KiB in which JSON escapes every character, and the other fields. */
const MAX_BODY_BYTES = 600 * 1024;
const HOUR_MS = 60 * 60 * 1000;
/** The clock of GitHub can be behind the clock of Cloudflare. */
const CLOCK_SLACK_MS = 60_000;

const STATUS = '/v1/reports/';
const PRIVATE_PARTS = '/v1/private/';

function readConfig(env: Env): { app: GitHubApp; globalLimit: number } {
  const globalLimit = Number(env.GLOBAL_LIMIT_PER_HOUR);
  const valid =
    /^[\w-]{1,64}$/.test(env.GITHUB_APP_ID ?? '') &&
    /^\d{1,20}$/.test(env.GITHUB_APP_INSTALLATION_ID ?? '') &&
    (env.GITHUB_APP_PRIVATE_KEY ?? '').trim().startsWith('-----BEGIN PRIVATE KEY-----') &&
    Number.isInteger(globalLimit) &&
    globalLimit > 0;
  if (!valid) throw new RequestError(503, 'worker_misconfigured');
  return { app: { appId: env.GITHUB_APP_ID, installationId: env.GITHUB_APP_INSTALLATION_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY }, globalLimit };
}

async function readJson(request: Request): Promise<unknown> {
  // A web page cannot send this content type to another origin without a CORS preflight, which this Worker never allows.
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

async function submit(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { app, globalLimit } = readConfig(env);
  await enforceRateLimit(env.RATE_LIMITER, request);
  const report = parseReport(await readJson(request));
  if (looksPrivate(report.description) || looksPrivate(report.steps ?? '')) throw new RequestError(422, 'suspected_secret');

  const record = env.REPORT_RECORDS.getByName(report.id);
  const begun: Begin = await record.begin(await payloadHash(report), Date.now());
  if (begun.state === 'done') return Response.json({ number: begun.number }, { status: 200 });
  if (begun.state === 'conflict') throw new RequestError(409, 'id_conflict');
  if (begun.state === 'pending') throw new RequestError(409, 'report_pending', { 'retry-after': '60' });
  if (begun.state === 'recheck') {
    const number = await findIssue(app, report.id, begun.startedAt - CLOCK_SLACK_MS, ctx);
    if (number === 'unknown') throw new RequestError(409, 'report_uncertain');
    if (number !== 'absent') {
      await record.finish(number);
      return Response.json({ number });
    }
    // The list is complete and a minute has passed, so the first attempt made no issue.
  }

  const { email, log } = report;
  const hasPrivatePart = email !== undefined || log !== undefined;
  const privatePart = env.REPORT_PRIVATE_PARTS.getByName(begun.token);
  const release = async () => {
    await privatePart.remove();
    await record.releaseIfUnfiled();
  };
  try {
    const budget = await env.REPORT_BUDGET.getByName('global').take(globalLimit, HOUR_MS, Date.now());
    if (!budget.ok) throw new RequestError(429, 'rate_limited', { 'retry-after': String(budget.retryAfter) });
    if (hasPrivatePart) await privatePart.save({ email, log });
  } catch (error) {
    await release();
    throw error;
  }
  const link = hasPrivatePart ? `${new URL(request.url).origin}${PRIVATE_PARTS}${begun.token}` : undefined;
  const outcome = await createIssue(app, renderIssue(report, link), ctx);
  if (outcome === 'notCreated') {
    await release();
    throw new RequestError(503, 'github_unavailable');
  }
  if (outcome === 'maybeCreated') throw new RequestError(409, 'report_uncertain');
  await record.finish(outcome.number);
  return Response.json({ number: outcome.number }, { status: 201 });
}

/** The random id proves who asks, because only the sender has it. */
async function status(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { app } = readConfig(env);
  await enforceRateLimit(env.READ_LIMITER, request);
  const id = z.uuidv4().safeParse(new URL(request.url).pathname.slice(STATUS.length).toLowerCase());
  const number = id.success ? await env.REPORT_RECORDS.getByName(id.data).number() : undefined;
  if (number === undefined) throw new RequestError(404, 'not_found');
  const progress = await readProgress(app, number, ctx);
  if (!progress) throw new RequestError(503, 'github_unavailable');
  return Response.json({ number, progress });
}

/** The link in the private issue opens this page. Plain text, because the log comes from outside. */
async function readPrivatePart(request: Request, env: Env): Promise<Response> {
  await enforceRateLimit(env.READ_LIMITER, request);
  const token = new URL(request.url).pathname.slice(PRIVATE_PARTS.length);
  const part = /^[0-9a-f]{64}$/.test(token) ? await env.REPORT_PRIVATE_PARTS.getByName(token).read() : undefined;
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

async function health(_request: Request, env: Env): Promise<Response> {
  readConfig(env);
  return Response.json({ status: 'ok' });
}

const ROUTES = new Map([
  ['/health', { method: 'GET', handle: health }],
  ['/v1/reports', { method: 'POST', handle: submit }],
]);

function findRoute(path: string) {
  if (path.startsWith(STATUS)) return { method: 'GET', handle: status };
  if (path.startsWith(PRIVATE_PARTS)) return { method: 'GET', handle: readPrivatePart };
  return ROUTES.get(path);
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const match = findRoute(new URL(request.url).pathname);
  if (!match) throw new RequestError(404, 'not_found');
  if (request.method !== match.method) throw new RequestError(405, 'method_not_allowed', { allow: match.method });
  return match.handle(request, env, ctx);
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

export default {
  async fetch(request, env, ctx) {
    const delivery = route(request, env, ctx).catch(errorResponse);
    // Save the issue number even if the desktop disconnects while GitHub is answering.
    ctx.waitUntil(delivery);
    const response = await delivery;
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-content-type-options', 'nosniff');
    return response;
  },
} satisfies ExportedHandler<Env>;
