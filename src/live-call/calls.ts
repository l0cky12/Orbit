import type { WebSocket } from 'ws';

/** 24 kHz mono samples of 16 bits, little-endian. Each message holds whole samples. */
type Sound = Buffer;
export type Caller = { say(sound: Sound): void };
/** What answers a call. `hangUp` runs once, however the call ended. */
export type Line = { hear(sound: Sound): void; hangUp(): void };
export type OpenLine = (sessionId: string, caller: Caller) => Line;
export type CallView = { sessionId: string; startedAt: string };

type Call = CallView & { socket: WebSocket; line: Line; ping: NodeJS.Timeout };

export const CLOSE = { stopping: 1001, notSound: 1003, movedToNewCall: 4000 } as const;
const PING_MS = 10_000;
/* The first ping after a long block of the event loop goes out before the answers that already arrived are read. */
const UNANSWERED_PINGS = 2;
const CLOSES_WITHIN_MS = 2_000;
const MAX_UNSENT_BYTES = 4 * 1_048_576;

/** Holds at most one call for each session. */
export class Calls {
  readonly #openLine: OpenLine;
  readonly #pingMs: number;
  readonly #active = new Map<string, Call>();

  constructor(openLine: OpenLine, pingMs = PING_MS) {
    this.#openLine = openLine;
    this.#pingMs = pingMs;
  }

  list(): CallView[] {
    return [...this.#active.values()].map(({ sessionId, startedAt }) => ({ sessionId, startedAt }));
  }

  /** A phone that lost its connection calls again before the old call is known to be dead, so the newest call wins. */
  start(sessionId: string, socket: WebSocket): void {
    this.#end(this.#active.get(sessionId), CLOSE.movedToNewCall, 'this chat has a newer call');

    const line = this.#openLine(sessionId, {
      say(sound) {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > MAX_UNSENT_BYTES) return socket.terminate();
        socket.send(sound);
      },
    });

    let unanswered = 0;
    const isAlive = () => void (unanswered = 0);
    const ping = setInterval(() => {
      if (unanswered >= UNANSWERED_PINGS) return socket.terminate();
      unanswered++;
      socket.ping();
    }, this.#pingMs);
    const call: Call = { sessionId, startedAt: new Date().toISOString(), socket, line, ping };
    this.#active.set(sessionId, call);

    socket.on('pong', isAlive);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => this.#end(call));
    socket.on('message', (data, isBinary) => {
      if (this.#active.get(sessionId) !== call) return;
      isAlive();
      if (isBinary && Buffer.isBuffer(data) && data.length % 2 === 0) line.hear(data);
      else this.#end(call, CLOSE.notSound, 'send 16-bit samples in binary messages');
    });
  }

  close(): void {
    for (const call of this.#active.values()) this.#end(call, CLOSE.stopping, 'agentd is stopping');
  }

  #end(call: Call | undefined, code?: number, reason?: string): void {
    if (!call || this.#active.get(call.sessionId) !== call) return;
    this.#active.delete(call.sessionId);
    clearInterval(call.ping);
    if (call.socket.readyState !== call.socket.CLOSED) {
      call.socket.close(code, reason);
      setTimeout(() => call.socket.terminate(), CLOSES_WITHIN_MS).unref();
    }
    call.line.hangUp();
  }
}
