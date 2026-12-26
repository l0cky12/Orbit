import { ApiError } from './errors.ts';

const MAX_KEYS = 50_000;

export class RateLimit {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #seen = new Map<string, { count: number; until: number }>();

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  take(key: string): void {
    const now = Date.now();
    const known = this.#seen.get(key);
    const entry = known && known.until > now ? known : { count: 0, until: now + this.#windowMs };
    if (entry.count >= this.#limit) throw new ApiError(429, 'too_many_requests', 'There were too many requests. Wait, then try again.');
    entry.count++;
    this.#seen.delete(key);
    this.#seen.set(key, entry);
    const [oldest] = this.#seen.keys();
    if (this.#seen.size > MAX_KEYS && oldest !== undefined) this.#seen.delete(oldest);
  }
}
