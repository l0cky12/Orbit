import type { Readable, Writable } from 'node:stream';

export type CdpEvent = { method: string; params: Record<string, unknown>; sessionId?: string };
type Answer = { id: number; result?: unknown; error?: { code: number; message: string } };
type Call = { sessionId: string | undefined; resolve(result: unknown): void; reject(error: Error): void };

export type Send = <Result = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Result>;
export type Cdp = { send: Send; onEvent(listener: (event: CdpEvent) => void): void; fail(error: Error): void };

export class PageClosed extends Error {
  override message = 'the page closed. Call browser_read to see what is open now.';
}

const NO_SUCH_SESSION = -32001;

export const endedSessionIn = ({ method, params, sessionId }: CdpEvent): unknown =>
  method === 'Target.detachedFromTarget' ? params.sessionId : method === 'Inspector.targetCrashed' ? sessionId : undefined;

/** The DevTools protocol of Chromium over a pair of pipes, where a zero byte ends each message. */
export function connectCdp(input: Writable, output: Readable): Cdp {
  const waiting = new Map<number, Call>();
  const listeners: ((event: CdpEvent) => void)[] = [];
  let failure: Error | null = null;
  let lastId = 0;

  const rejectWhere = (isAffected: (call: Call) => boolean, error: Error) => {
    for (const [id, call] of waiting) {
      if (!isAffected(call)) continue;
      waiting.delete(id);
      call.reject(error);
    }
  };
  const receive = (message: Answer | CdpEvent) => {
    if ('method' in message) {
      const gone = endedSessionIn(message);
      if (gone !== undefined) rejectWhere(({ sessionId }) => sessionId === gone, new PageClosed());
      return listeners.forEach((listener) => listener(message));
    }
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(message.error.code === NO_SUCH_SESSION ? new PageClosed() : new Error(message.error.message));
    else call?.resolve(message.result);
  };

  let unread: Buffer[] = [];
  input.on('error', () => {});
  output.on('error', () => {});
  output.on('data', (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      receive(JSON.parse(Buffer.concat([...unread, chunk.subarray(start, end)]).toString('utf8')));
      unread = [];
      start = end + 1;
    }
    unread.push(chunk.subarray(start));
  });

  return {
    send: <Result>(method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
      new Promise<Result>((resolve, reject) => {
        if (failure) return reject(failure);
        const id = ++lastId;
        waiting.set(id, { sessionId, resolve: (result) => resolve(result as Result), reject });
        input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
      }),
    onEvent: (listener) => void listeners.push(listener),
    fail: (error) => {
      failure = error;
      rejectWhere(() => true, error);
    },
  };
}
