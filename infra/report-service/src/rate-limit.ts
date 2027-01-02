import { RequestError } from './errors';
import type { Redis } from './redis';
import { take } from './store';

const MINUTE_MS = 60_000;
/** Status checks and the private part have a limit of their own, so they cannot block a new report. */
const LIMITS = { send: 5, read: 30 };

function clientNetwork(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [left = [], right] = ip.split('::').map((half) => half.split(':').filter(Boolean));
  const groups = right ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).join(':');
}

/** Vercel sets the address itself and drops one that the client sends. */
export async function enforceRateLimit(redis: Redis, kind: keyof typeof LIMITS, request: Request): Promise<void> {
  const network = clientNetwork(request.headers.get('x-real-ip') ?? 'unknown');
  const { ok } = await take(redis, `${kind}:${network}`, LIMITS[kind], MINUTE_MS, Date.now());
  if (!ok) throw new RequestError(429, 'rate_limited', { 'retry-after': '60' });
}
