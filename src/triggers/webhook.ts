import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { SourceOf } from './event.js';

const TOLERANCE_SECONDS = 300;
const PREFIX = 'whsec_';

export const newSecret = () => `${PREFIX}${randomBytes(32).toString('base64')}`;

type Signed = { dedupeKey: string; type: string | null };
type Delivery = { headers: IncomingHttpHeaders; body: Buffer; secret: string; now: Date };

const header = (headers: IncomingHttpHeaders, name: string) => [headers[name] ?? ''].flat()[0] ?? '';

/** Cheap to ask before the body is read. It says nothing about whether the signature is right. */
export const hasSignature = (headers: IncomingHttpHeaders) => header(headers, 'webhook-signature') !== '' || header(headers, 'x-hub-signature-256') !== '';

function isSame(given: string, wanted: string): boolean {
  const [one, other] = [Buffer.from(given), Buffer.from(wanted)];
  return one.length === other.length && timingSafeEqual(one, other);
}

/** https://www.standardwebhooks.com signs the message id and the time, so an old request cannot be sent again. */
function standard({ headers, body, secret, now }: Delivery): Signed | null {
  const id = header(headers, 'webhook-id');
  const sentAt = header(headers, 'webhook-timestamp');
  if (id === '' || id.length > 200 || !/^\d{1,12}$/.test(sentAt) || Math.abs(now.getTime() / 1000 - Number(sentAt)) > TOLERANCE_SECONDS) return null;
  const key = Buffer.from(secret.slice(PREFIX.length), 'base64');
  const wanted = `v1,${createHmac('sha256', key).update(`${id}.${sentAt}.`).update(body).digest('base64')}`;
  const isValid = header(headers, 'webhook-signature').split(' ').some((given) => isSame(given, wanted));
  return isValid ? { dedupeKey: `webhook:${id}`, type: null } : null;
}

/** GitHub signs only the body. Its delivery id could be changed by whoever sends a request again, so the body is the key. */
function github({ headers, body, secret }: Delivery): Signed | null {
  const wanted = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  if (!isSame(header(headers, 'x-hub-signature-256'), wanted)) return null;
  return { dedupeKey: `body:${createHash('sha256').update(body).digest('hex')}`, type: header(headers, 'x-github-event').slice(0, 100) || null };
}

export const verify = (signing: SourceOf<'webhook'>['signing'], delivery: Delivery): Signed | null => ({ standard, github })[signing](delivery);
