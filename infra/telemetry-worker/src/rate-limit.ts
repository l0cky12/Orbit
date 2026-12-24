import { RequestError } from './errors';

// One IPv6 customer usually holds a whole /64, so each /64 shares one count.
function clientNetwork(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [left = [], right] = ip.split('::').map((half) => half.split(':').filter(Boolean));
  const groups = right ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).join(':');
}

export async function enforceRateLimit(limiter: RateLimit, request: Request): Promise<void> {
  const { success } = await limiter.limit({ key: clientNetwork(request.headers.get('cf-connecting-ip') ?? 'unknown') });
  if (!success) throw new RequestError(429, 'rate_limited', { 'retry-after': '60' });
}
