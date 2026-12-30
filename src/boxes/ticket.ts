import { createHmac, timingSafeEqual } from 'node:crypto';

const TICKET_LIFE_MS = 10 * 60_000;

export const isDesktopBot = (bot: string) => /^[A-Za-z0-9_-]{1,200}$/.test(bot);

function proofOf(token: string, expires: number, bot?: string) {
  const desktop = bot === undefined ? 'desktop' : `desktop:${bot}`;
  return createHmac('sha256', token).update(`${desktop}:${expires}`).digest('hex');
}

export function signTicket(token: string, bot?: string): string {
  if (bot !== undefined && !isDesktopBot(bot)) throw new Error('Invalid Bot id for a desktop');
  const expires = Date.now() + TICKET_LIFE_MS;
  return `${expires}.${proofOf(token, expires, bot)}`;
}

/** Opens one desktop of a box for a short time. The link never holds the token. */
export function desktopLink(address: string, token: string, bot?: string): string {
  const query = new URLSearchParams({ ticket: signTicket(token, bot) });
  if (bot !== undefined) query.set('bot', bot);
  const viewer = new URLSearchParams({ autoconnect: 'true', resize: 'scale', path: `socket?${query}` });
  return `${address}/desktop/vnc.html#${viewer}`;
}

export function isValidTicket(token: string, ticket: string, bot?: string): boolean {
  if (bot !== undefined && !isDesktopBot(bot)) return false;
  const [, expires, proof] = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(ticket) ?? [];
  if (expires === undefined || proof === undefined || Number(expires) < Date.now()) return false;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(proofOf(token, Number(expires), bot)));
}
