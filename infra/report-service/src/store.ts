import type { Redis } from './redis';

const DAY_SECONDS = 24 * 60 * 60;
/** As long as the issue stays. scripts/delete-old-reports.mjs deletes that one. */
const RECORD_DAYS = 365;
const PRIVATE_DAYS = 90;
/** Longer than `maxDuration` in vercel.json, so an attempt has ended before the next one can start. */
const ATTEMPT_MS = 60_000;

/** `token` names the private part of a report. Only the issue has it, never the sender. */
export type Begin =
  | { state: 'pending' }
  | { state: 'conflict' }
  | { state: 'new'; claim: Claim }
  | { state: 'recheck'; claim: Claim }
  | { state: 'done'; number: number };

export interface Claim {
  hash: string;
  token: string;
  startedAt: number;
  number?: number;
}

const recordKey = (id: string) => `report:${id}`;
const attemptKey = (id: string) => `attempt:${id}`;
const privateKey = (token: string) => `private:${token}`;

const newToken = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const readClaim = (reply: unknown): Claim | undefined => (typeof reply === 'string' ? (JSON.parse(reply) as Claim) : undefined);

/** Only one request at a time holds the attempt of an id, so only one can file its issue. */
export async function begin(redis: Redis, id: string, hash: string, now: number): Promise<Begin> {
  const [attempt, reply] = await redis.run(['SET', attemptKey(id), 1, 'NX', 'PX', ATTEMPT_MS], ['GET', recordKey(id)]);
  const claim = readClaim(reply);
  if (claim && claim.hash !== hash) return { state: 'conflict' };
  if (claim?.number !== undefined) return { state: 'done', number: claim.number };
  if (attempt !== 'OK') return { state: 'pending' };
  if (claim) return { state: 'recheck', claim };
  const fresh: Claim = { hash, token: newToken(), startedAt: now };
  await redis.run(['SET', recordKey(id), JSON.stringify(fresh), 'EX', RECORD_DAYS * DAY_SECONDS]);
  return { state: 'new', claim: fresh };
}

export async function finish(redis: Redis, id: string, claim: Claim, number: number): Promise<void> {
  await redis.run(['SET', recordKey(id), JSON.stringify({ ...claim, number }), 'XX', 'KEEPTTL']);
}

/** Forgets a report that made no issue, so that the sender can try again at once. */
export async function release(redis: Redis, id: string, claim: Claim): Promise<void> {
  await redis.run(['DEL', privateKey(claim.token), recordKey(id), attemptKey(id)]);
}

export async function issueNumber(redis: Redis, id: string): Promise<number | undefined> {
  const [reply] = await redis.run(['GET', recordKey(id)]);
  return readClaim(reply)?.number;
}

export interface PrivatePart {
  email?: string | undefined;
  log?: string | undefined;
}

/** The log and the email of one report. Their key expires before the record does. */
export async function savePrivatePart(redis: Redis, token: string, part: PrivatePart): Promise<void> {
  await redis.run(['SET', privateKey(token), JSON.stringify(part), 'EX', PRIVATE_DAYS * DAY_SECONDS]);
}

export async function readPrivatePart(redis: Redis, token: string): Promise<PrivatePart | undefined> {
  const [reply] = await redis.run(['GET', privateKey(token)]);
  return typeof reply === 'string' ? (JSON.parse(reply) as PrivatePart) : undefined;
}

export type Take = { ok: true } | { ok: false; retryAfter: number };

/** Counts one use of `name` in the current window. */
export async function take(redis: Redis, name: string, limit: number, windowMs: number, now: number): Promise<Take> {
  const window = Math.floor(now / windowMs);
  const key = `count:${name}:${window}`;
  const [, count] = await redis.run(['SET', key, 0, 'NX', 'PX', 2 * windowMs], ['INCR', key]);
  if (Number(count) <= limit) return { ok: true };
  return { ok: false, retryAfter: Math.ceil(((window + 1) * windowMs - now) / 1000) };
}
