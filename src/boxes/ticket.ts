import { createHmac, timingSafeEqual } from 'node:crypto';

const TICKET_LIFE_MS = 10 * 60_000;

const proofOf = (token: string, expires: number) => createHmac('sha256', token).update(`desktop:${expires}`).digest('hex');

/** Opens the desktop of a box for a short time, so the link to it never holds the token. */
export function signTicket(token: string): string {
  const expires = Date.now() + TICKET_LIFE_MS;
  return `${expires}.${proofOf(token, expires)}`;
}

export function isValidTicket(token: string, ticket: string): boolean {
  const [, expires, proof] = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(ticket) ?? [];
  if (expires === undefined || proof === undefined || Number(expires) < Date.now()) return false;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(proofOf(token, Number(expires))));
}
