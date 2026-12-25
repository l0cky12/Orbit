import type { Db } from '../db.js';
import type { AgentEvent, EventLog } from '../events.js';
import { errorMessage, type Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { alertFor, botOf, canAlert, messageOf, TEST_MESSAGE, type Bot, type Message } from './alerts.js';
import { DeadToken, type Apns } from './apns.js';
import { Devices, type Device, type Waiting } from './devices.js';
import { isQuiet, type Registration } from './registration.js';
import { sendToWebhook } from './webhook.js';

const PAGE = 200;
const LISTED_SESSIONS = 50;

export type Channel = 'apns' | 'webhook' | 'local';
export type DeviceView = Omit<Registration, 'apnsToken'> & { id: string; hasApnsToken: boolean; channel: Channel };
export type BotView = Bot & { sessionId: string };
type Sender = { channel: Channel; send(message: Message, signal: AbortSignal): Promise<void> };

/** Turns new events into messages for each registered iPhone, over the best channel that works for it. */
export class Notifications {
  readonly #db: Db;
  readonly #log: EventLog;
  readonly #logger: Logger;
  readonly #apns: Apns | null;
  readonly #devices: Devices;
  readonly #closing = new AbortController();
  readonly #unsubscribe: () => void;
  #cursor: number;

  constructor(deps: { home: string; db: Db; log: EventLog; secrets: Secrets; logger: Logger; apns: Apns | null }) {
    this.#db = deps.db;
    this.#log = deps.log;
    this.#logger = deps.logger;
    this.#apns = deps.apns;
    this.#devices = new Devices(deps.home, deps.secrets);
    this.#cursor = this.#lastSeq();
    this.#unsubscribe = deps.log.subscribe(() => this.#readNew());
  }

  close(): void {
    this.#unsubscribe();
    this.#closing.abort();
  }

  overview = (): { apns: boolean; devices: DeviceView[] } => ({ apns: this.#apns !== null, devices: this.#devices.all().map(this.#view) });

  register = (id: string, registration: Registration): DeviceView => this.#view(this.#devices.register(id, registration));

  remove = (id: string): boolean => this.#devices.remove(id);

  /** Ignores mutes and quiet hours, because the user asked for this message now. */
  async test(id: string): Promise<Channel | null> {
    const device = this.#devices.get(id);
    return device && this.#deliver(device, TEST_MESSAGE);
  }

  /** The messages after number `after` that no push channel took. The phone names the last one it showed, so a lost answer loses no message. */
  collect(id: string, after: number): Waiting[] | null {
    this.#devices.dropWaiting(id, ({ number, message }) => number <= after || (message.callId !== null && this.#isSettled(message)));
    return this.#devices.get(id)?.waiting ?? null;
  }

  bots(): BotView[] {
    const sessions = this.#log.recentSessionIds(LISTED_SESSIONS).map((sessionId) => {
      const events = this.#log.read(sessionId);
      return { ...botOf(events), sessionId, lastSeq: events.at(-1)?.seq ?? 0 };
    });
    const newest = new Map<string, BotView>();
    for (const { id, name, sessionId } of sessions.sort((one, other) => other.lastSeq - one.lastSeq)) {
      if (!newest.has(id)) newest.set(id, { id, name, sessionId });
    }
    return [...newest.values()];
  }

  card(callId: string): { sessionId: string; callId: string } | null {
    const row = this.#db
      .prepare<[string], { session_id: string }>(`SELECT session_id FROM events WHERE kind = 'waiting_approval' AND json_extract(body, '$.callId') = ? ORDER BY seq DESC LIMIT 1`)
      .get(callId);
    return row ? { sessionId: row.session_id, callId } : null;
  }

  #readNew(): void {
    try {
      if (this.#devices.all().length === 0) this.#cursor = this.#lastSeq();
      for (let page = this.#log.readAll(this.#cursor, PAGE); page.length > 0; page = this.#log.readAll(this.#cursor, PAGE)) {
        for (const event of page) {
          this.#cursor = event.seq;
          this.#announce(event);
        }
      }
    } catch (error) {
      this.#logger.error('new events could not be read for notifications', { error: errorMessage(error) });
    }
  }

  #announce(event: AgentEvent): void {
    if (!canAlert(event)) return;
    const alert = alertFor(event, this.#log.read(event.sessionId).filter(({ seq }) => seq <= event.seq));
    if (!alert) return;
    for (const device of this.#devices.all()) {
      const isSilent = device.mutedBots.includes(alert.bot.id) || (device.quietHours !== null && isQuiet(device.quietHours, new Date(alert.at)));
      if (!isSilent) void this.#deliver(device, messageOf(alert, device.showPreview)).catch((error: unknown) => this.#logger.error('a notification was lost', { error: errorMessage(error) }));
    }
  }

  async #deliver(device: Device, message: Message): Promise<Channel> {
    for (const { channel, send } of this.#senders(device)) {
      try {
        await send(message, this.#closing.signal);
        return channel;
      } catch (error) {
        this.#logger.error('a notification could not be sent, so the next channel is tried', { channel, error: errorMessage(error) });
        if (error instanceof DeadToken && device.apnsToken) this.#devices.forgetToken(device.id, device.apnsToken);
      }
    }
    this.#devices.queue(device.id, message);
    return 'local';
  }

  #senders({ apnsToken, webhook }: Device): Sender[] {
    const apns = this.#apns;
    return [
      ...(apns && apnsToken ? [{ channel: 'apns' as const, send: (message: Message, signal: AbortSignal) => apns.send(apnsToken, message, signal) }] : []),
      ...(webhook ? [{ channel: 'webhook' as const, send: (message: Message, signal: AbortSignal) => sendToWebhook(webhook, message, signal) }] : []),
    ];
  }

  #view = (device: Device): DeviceView => {
    const { id, name, apnsToken, webhook, mutedBots, quietHours, showPreview } = device;
    return { id, name, webhook, mutedBots, quietHours, showPreview, hasApnsToken: apnsToken !== null, channel: this.#senders(device)[0]?.channel ?? 'local' };
  };

  #isSettled({ sessionId, callId }: Message): boolean {
    return this.#db
      .prepare(`SELECT 1 FROM events WHERE session_id = ? AND kind IN ('approval_decided', 'tool_result') AND json_extract(body, '$.callId') = ? LIMIT 1`)
      .get(sessionId, callId) !== undefined;
  }

  #lastSeq(): number {
    return this.#db.prepare<[], { seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get()?.seq ?? 0;
  }
}
