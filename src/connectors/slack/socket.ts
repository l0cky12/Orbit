import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { errorMessage, type Logger } from '../../logger.js';
import { describeError } from '../../log-fields.js';
import { parseJson } from '../../provider.js';
import { SlackRefusal } from './api.js';

export type SocketState = { kind: 'connecting'; error: string | null } | { kind: 'connected' } | { kind: 'refused'; error: string };
export type SocketTiming = { silenceMs: number; firstRetryMs: number; longestRetryMs: number };
/** Slack pings each open connection, so a connection without a ping for this long is dead. */
export const SOCKET_TIMING: SocketTiming = { silenceMs: 45_000, firstRetryMs: 1_000, longestRetryMs: 60_000 };

const HANDSHAKE_MS = 15_000;
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const LINK_DISABLED = 'Socket Mode is turned off in the settings of the Slack app.';

const Frame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), connection_info: z.object({ app_id: z.string() }).optional() }),
  z.object({ type: z.literal('disconnect'), reason: z.string().optional() }),
  z.object({ type: z.literal('events_api'), envelope_id: z.string(), payload: z.unknown() }),
]);
const Envelope = z.object({ envelope_id: z.string() });

/** One Socket Mode link for one app-level token. Slack replaces each connection every few hours, so the old one stays open until the new one says hello. */
export class SlackSocket {
  readonly #open: () => Promise<string>;
  readonly #onEvent: (payload: unknown) => void;
  readonly #log: Logger;
  readonly #timing: SocketTiming;
  readonly #closing = new AbortController();
  readonly #live = new Set<WebSocket>();
  #state: SocketState = { kind: 'connecting', error: null };
  #app: string | null = null;

  constructor(deps: { open: () => Promise<string>; onEvent: (payload: unknown) => void; log: Logger; timing: SocketTiming }) {
    this.#open = deps.open;
    this.#onEvent = deps.onEvent;
    this.#log = deps.log;
    this.#timing = deps.timing;
    void this.#run();
  }

  get state(): SocketState {
    return this.#state;
  }

  /** The ID of the Slack app behind the token, once Slack has told it. */
  get app(): string | null {
    return this.#app;
  }

  close(): void {
    this.#closing.abort();
    for (const socket of this.#live) socket.terminate();
  }

  async #run(): Promise<void> {
    const { firstRetryMs, longestRetryMs } = this.#timing;
    let failures = 0;
    while (!this.#closing.signal.aborted) {
      try {
        const url = await this.#open();
        if (this.#closing.signal.aborted) return;
        await this.#connection(url, () => (failures = 0));
      } catch (error) {
        if (this.#closing.signal.aborted) return;
        if (error instanceof SlackRefusal && error.isFinal) {
          this.#state = { kind: 'refused', error: error.message };
          return;
        }
        this.#state = { kind: 'connecting', error: errorMessage(error) };
        this.#log.error('the Slack connection ended; agentd connects again', describeError(error));
      }
      const pause = Math.min(firstRetryMs * 2 ** failures++, longestRetryMs) * (0.75 + Math.random() / 2);
      await sleep(pause, undefined, { signal: this.#closing.signal }).catch(() => {});
    }
  }

  /** Resolves when Slack asks for a new connection, and rejects when this one breaks. */
  #connection(url: string, onHello: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { handshakeTimeout: HANDSHAKE_MS, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
      this.#live.add(socket);
      const silence = setTimeout(() => socket.terminate(), this.#timing.silenceMs);
      const heard = () => void silence.refresh();
      socket.on('ping', heard);
      socket.on('message', (data) => {
        heard();
        const raw = parseJson(data.toString());
        const frame = Frame.safeParse(raw).data;
        if (frame?.type === 'events_api') {
          try {
            this.#onEvent(frame.payload);
          } catch (error) {
            return this.#log.error('a Slack event could not be kept, so Slack has to send it again', describeError(error));
          }
        }
        const envelope = Envelope.safeParse(raw);
        if (envelope.success) socket.send(JSON.stringify({ envelope_id: envelope.data.envelope_id }));
        if (frame?.type === 'hello') {
          onHello();
          this.#app = frame.connection_info?.app_id ?? null;
          this.#state = { kind: 'connected' };
          for (const other of this.#live) if (other !== socket) other.close();
        }
        if (frame?.type === 'disconnect') {
          if (frame.reason === 'link_disabled') reject(new Error(LINK_DISABLED));
          else resolve();
        }
      });
      socket.on('error', reject);
      socket.on('close', () => {
        clearTimeout(silence);
        this.#live.delete(socket);
        reject(new Error('Slack closed the connection.'));
      });
    });
  }
}
