import { createHmac, randomBytes as nodeRandomBytes } from 'node:crypto';
import type { Fetch, Network } from '../src/api/client';
import type { Vault } from '../src/state/connection';

export type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

export function memoryVault(saved: Record<string, string> = {}): Vault & { saved: Record<string, string> } {
  return {
    saved,
    read: async (key) => saved[key] ?? null,
    write: async (key, value) => void (saved[key] = value),
    remove: async (key) => void delete saved[key],
  };
}

export const randomBytes: Network['randomBytes'] = (count) => new Uint8Array(nodeRandomBytes(count));

const encoder = new TextEncoder();

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

/** Proves that it knows `knows`, then answers each request with `reply` and records what was sent. */
export function fakeFetch(reply: (sent: Sent, signal: AbortSignal) => Response | Promise<Response>, knows = 'secret'): { fetch: Fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, { method = 'GET', headers, body, signal }) => {
      const { pathname, searchParams, port } = new URL(url);
      if (pathname === '/identity') return new Response(createHmac('sha256', knows).update(`${searchParams.get('nonce')}:${port}`).digest('hex'));
      const request = { url, method, headers, body: body === undefined ? undefined : (JSON.parse(body) as unknown) };
      sent.push(request);
      return reply(request, signal);
    },
  };
}

export function eventStream(chunks: readonly (string | Uint8Array)[], { end = true } = {}): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
        if (end) controller.close();
      },
    }),
  );
}

export const frame = (event: { seq: number }) => `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
