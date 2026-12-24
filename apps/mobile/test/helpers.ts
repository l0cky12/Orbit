import type { Fetch } from '../src/api/client';

export type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

const encoder = new TextEncoder();

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

/** Answers each request with `reply` and records what was sent. */
export function fakeFetch(reply: (sent: Sent, signal: AbortSignal) => Response | Promise<Response>): { fetch: Fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, { method = 'GET', headers, body, signal }) => {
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
