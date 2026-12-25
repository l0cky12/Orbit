import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Diagrams } from './diagrams.js';
import { PAGE_POLICY, pageHtml } from './render.js';
import type { PageStore } from './store.js';

/** The relay in apps/mobile/relay passes this path on without a token, so the last part must stay a secret that cannot be guessed. */
const SHARE_PATH = /^\/share\/([A-Za-z0-9_-]{43})$/;
const RELAY_PORT = 7718;
const RELAY_TIMEOUT_MS = 1_500;

export const sharePath = (token: string) => `/share/${token}`;

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': `${PAGE_POLICY}; frame-ancestors 'none'; sandbox allow-popups allow-popups-to-escape-sandbox`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
};

/** Answers a request for a shared Page, and returns false for every other request. It needs no token of agentd, so it only ever reads. */
export async function answerShare(incoming: IncomingMessage, response: ServerResponse, { pages, diagrams }: { pages: PageStore; diagrams: Diagrams }): Promise<boolean> {
  const { pathname } = new URL(incoming.url ?? '/', 'http://127.0.0.1');
  if (!pathname.startsWith('/share/') || incoming.method !== 'GET') return false;
  const token = SHARE_PATH.exec(pathname)?.[1];
  const page = token === undefined ? null : pages.shared(token);
  const html = Buffer.from(page ? await pageHtml(page, diagrams) : '<!doctype html><meta charset="utf-8"><title>Not shared</title><p>This Page is not shared, or the link was turned off.</p>');
  response.writeHead(page ? 200 : 404, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
  response.end(html);
  return true;
}

const tailscaleAddress = () =>
  Object.entries(networkInterfaces())
    .flatMap(([name, addresses]) => (/^(tailscale|utun)/i.test(name) ? (addresses ?? []) : []))
    .find(({ family, address }) => family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address))?.address;

/** The address of the relay on this computer when it runs and can prove that it belongs to this agentd. */
export async function relayUrl(token: string, address = tailscaleAddress(), port = RELAY_PORT): Promise<string | null> {
  if (address === undefined) return null;
  const nonce = randomBytes(32).toString('hex');
  const url = `http://${address}:${port}`;
  try {
    const answer = await fetch(`${url}/identity?nonce=${nonce}`, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), redirect: 'error' });
    return (await answer.text()) === createHmac('sha256', token).update(`${nonce}:${port}`).digest('hex') ? url : null;
  } catch {
    return null;
  }
}
