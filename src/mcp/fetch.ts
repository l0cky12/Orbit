import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('the server sent an answer that is not JSON');
  }
}

export function guarded(response: Response): Response {
  if (!response.body) return response;
  let size = 0;
  const cap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) controller.error(new Error(`the server sent more than ${MAX_RESPONSE_BYTES} bytes in one answer`));
      else controller.enqueue(chunk);
    },
  });
  const answer = new Response(response.body.pipeThrough(cap), response);
  return Object.assign(answer, { json: async () => parse(await answer.text()) });
}

export function withHeader(init: RequestInit | undefined, name: string, value: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(name, value);
  return { ...init, headers };
}

export function withTimeLimit(init: RequestInit, limitMs: number): RequestInit {
  const limit = AbortSignal.timeout(limitMs);
  return { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit };
}

export async function sendWithoutRedirect(send: FetchLike, url: string | URL, init?: RequestInit): Promise<Response> {
  const response = await send(url, { ...init, redirect: 'manual' });
  const target = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
  if (target === null) return response;
  await response.body?.cancel();
  const { origin, pathname } = new URL(target, url);
  throw new Error(`the server moved to ${origin}${pathname}; add it again with that address`);
}
