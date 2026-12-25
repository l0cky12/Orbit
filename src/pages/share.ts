import type { IncomingMessage, ServerResponse } from 'node:http';
import { PAGE_POLICY, type PageRenderer } from './render.js';
import type { PageStore } from './store.js';

/** The relay in apps/mobile/relay passes this path on without a token, so the last part must stay a secret that cannot be guessed. */
const SHARE_PATH = /^\/share\/([A-Za-z0-9_-]{43})$/;

export const sharePath = (token: string) => `/share/${token}`;

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': `${PAGE_POLICY}; frame-ancestors 'none'; sandbox allow-popups allow-popups-to-escape-sandbox`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
};

/** Answers a request for a shared Page, and returns false for every other request. It needs no token of agentd, so it only ever reads. */
export async function answerShare(incoming: IncomingMessage, response: ServerResponse, { pages, renderer }: { pages: PageStore; renderer: PageRenderer }): Promise<boolean> {
  const { pathname } = new URL(incoming.url ?? '/', 'http://127.0.0.1');
  if (!pathname.startsWith('/share/') || incoming.method !== 'GET') return false;
  const token = SHARE_PATH.exec(pathname)?.[1];
  const page = token === undefined ? null : pages.shared(token);
  const html = Buffer.from(page ? await renderer.html(page) : '<!doctype html><meta charset="utf-8"><title>Not shared</title><p>This Page is not shared, or the link was turned off.</p>');
  response.writeHead(page ? 200 : 404, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
  response.end(html);
  return true;
}
