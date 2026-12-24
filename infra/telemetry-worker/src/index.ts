import { RequestError } from './errors';
import { installBucket } from './install';
import { enforceRateLimit } from './rate-limit';
import { parseReport } from './report';
import { scrubName, stackSignature } from './scrub';

export interface Env {
  INSTALL_ID_SALT: string;
  RATE_LIMITER: RateLimit;
  REPORTS: AnalyticsEngineDataset;
}

const MAX_BODY_BYTES = 16_384;
const MIN_SALT_LENGTH = 32;

function readSalt({ INSTALL_ID_SALT: salt }: Env): string {
  if (!salt || salt.length < MIN_SALT_LENGTH) throw new RequestError(503, 'worker_misconfigured');
  return salt;
}

async function readJson(request: Request): Promise<unknown> {
  // A web page cannot send this content type to another origin without a CORS preflight, which this Worker never allows.
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'unsupported_media_type');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'report_too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new RequestError(400, 'invalid_json');
  }
}

async function telemetry(request: Request, env: Env): Promise<Response> {
  const salt = readSalt(env);
  await enforceRateLimit(env.RATE_LIMITER, request);
  const report = parseReport(await readJson(request));
  const [errorClass, stack] = report.event === 'crash' ? [scrubName(report.error_class), stackSignature(report.stack)] : ['', ''];

  // Queries address these values by position, so add new ones only at the end. README.md lists the columns.
  env.REPORTS.writeDataPoint({
    indexes: [String(await installBucket(report.install_id, salt, new Date()))],
    blobs: [report.event, report.app_version, report.os, report.arch, errorClass, stack],
    doubles: [report.uptime_seconds],
  });
  return new Response(null, { status: 202 });
}

function health(_request: Request, env: Env): Response {
  readSalt(env);
  return Response.json({ status: 'ok' });
}

const ROUTES = new Map([
  ['/health', { method: 'GET', handle: health }],
  ['/v1/telemetry', { method: 'POST', handle: telemetry }],
]);

async function route(request: Request, env: Env): Promise<Response> {
  const match = ROUTES.get(new URL(request.url).pathname);
  if (!match) throw new RequestError(404, 'not_found');
  if (request.method !== match.method) throw new RequestError(405, 'method_not_allowed', { allow: match.method });
  return match.handle(request, env);
}

function errorResponse(error: unknown): Response {
  if (!(error instanceof RequestError)) {
    // Only the name is logged because the message can quote the report.
    console.error({ event: 'unexpected_error', name: error instanceof Error ? error.name : typeof error });
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
  const { status, code, headers } = error;
  if (status === 503) console.error({ event: code });
  return Response.json({ error: code }, { status, headers });
}

export default {
  async fetch(request, env) {
    const response = await route(request, env).catch(errorResponse);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-content-type-options', 'nosniff');
    return response;
  },
} satisfies ExportedHandler<Env>;
