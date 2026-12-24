import * as z from 'zod';
import { type Decision, decide } from './decide';
import { CHANNELS, type Channel, readManifest, Version } from './manifest';

const MIN_AGE_SECONDS = 300;
const JITTER_SECONDS = 300;

const PathSegment = z.string().regex(/^[\w-]+$/);

const Check = z.object({
  target: PathSegment,
  arch: PathSegment,
  bundleType: PathSegment.optional(),
  currentVersion: Version,
  bucket: z.string().regex(/^\d{1,2}$/).transform(Number).optional(),
  installId: z.string().regex(/^[\w.:-]{1,128}$/).optional(),
});

const uncached = { 'Cache-Control': 'no-store' };
const failure = (status: number, error: string, headers = {}) => Response.json({ error }, { status, headers: { ...uncached, ...headers } });

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

// The hash has no per-release salt, because an install must stay in the same bucket for every release.
async function bucketOf(installId: string): Promise<number> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(installId));
  return new DataView(digest).getUint32(0) % 100;
}

function cacheControl({ kind }: Decision): string {
  // A stored offer would outlive the kill switch.
  if (kind === 'offer') return 'no-store';
  const maxAge = MIN_AGE_SECONDS + Math.floor(Math.random() * (JITTER_SECONDS + 1));
  // Only "held" depends on the bucket, which can arrive in a header that is not part of a cache key.
  return `${kind === 'held' ? 'private' : 'public'}, max-age=${maxAge}`;
}

async function checkForUpdate(request: Request, url: URL, env: Cloudflare.Env): Promise<Response> {
  const [channelName = '', target, arch, version = '', ...rest] = url.pathname.slice(1).split('/');
  const channel = CHANNELS.find((name) => name === channelName.toLowerCase());
  if (!channel || !version || rest.length > 0) return failure(404, 'not_found');

  const identity = (header: string, parameter: string) => request.headers.get(header) ?? url.searchParams.get(parameter) ?? undefined;
  const check = Check.safeParse({
    target,
    arch,
    bundleType: url.searchParams.get('bundle_type') ?? undefined,
    currentVersion: decodeSegment(version),
    bucket: identity('X-Orbit-Bucket', 'bucket'),
    installId: identity('X-Orbit-Install-Id', 'install_id'),
  });
  if (!check.success) return failure(400, `invalid_${String(check.error.issues[0]?.path[0])}`);

  const { installId, ...client } = check.data;
  const bucket = client.bucket ?? (installId === undefined ? null : await bucketOf(installId));

  const decision = decide(await readManifest(env.R2_BUCKET, channel), { ...client, bucket });
  const headers = { 'Cache-Control': cacheControl(decision), 'X-Orbit-Decision': decision.kind };
  return decision.kind === 'offer' ? Response.json(decision.update, { headers }) : new Response(null, { status: 204, headers });
}

async function channelHealth(env: Cloudflare.Env, channel: Channel): Promise<string> {
  try {
    const manifest = await readManifest(env.R2_BUCKET, channel);
    if (!manifest) return 'unpublished';
    return manifest.killed ? 'killed' : 'live';
  } catch (error) {
    console.error(`Cannot read the ${channel} manifest`, error);
    return 'broken';
  }
}

async function health(env: Cloudflare.Env): Promise<Response> {
  const channels = Object.fromEntries(await Promise.all(CHANNELS.map(async (channel) => [channel, await channelHealth(env, channel)] as const)));
  const ok = !Object.values(channels).includes('broken');
  return Response.json({ status: ok ? 'ok' : 'degraded', channels }, { status: ok ? 200 : 503, headers: uncached });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET') return failure(405, 'method_not_allowed', { Allow: 'GET' });
    const url = new URL(request.url);
    if (url.pathname === '/health') return health(env);
    try {
      return await checkForUpdate(request, url, env);
    } catch (error) {
      console.error('Update check failed', error);
      return failure(503, 'manifest_unavailable');
    }
  },
} satisfies ExportedHandler<Cloudflare.Env>;
