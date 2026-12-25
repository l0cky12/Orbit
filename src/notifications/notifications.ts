import type { Db } from '../db.js';
import type { AgentEvent, EventLog } from '../events.js';
import { errorMessage, type Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { alertFor, messageOf, TEST_ALERT, withoutPrefix, type Alert, type Message } from './alerts.js';
import { DeadToken, type Apns } from './apns.js';
import { Devices, type Device } from './devices.js';
import { isQuiet, minutesUntilQuiet, type Registration } from './registration.js';
import { sendToWebhook } from './webhook.js';

const PAGE = 200;
const LISTED_BOTS = 200;
const DAY_MINUTES = 1_440;

export type Channel = 'apns' | 'webhook' | 'local';
export type DeviceView = Omit<Registration, 'apnsToken'> & { id: string; hasApnsToken: boolean; channel: Channel };
export type BotView = { id: string; name: string; sessionId: string };
type Sender = { channel: Channel; send(message: Message, signal: AbortSignal): Promise<void> };
type Entry = { id: string; number: number };

/* One row for each Bot, with its newest session. SQLite takes the other columns from the row that has the MAX. `botOf` in alerts.ts must agree. */
const BOTS = `
  SELECT id, title, sessionId, MAX(lastSeq) AS lastSeq FROM (
    SELECT created.session_id AS sessionId, json_extract(created.body, '$.title') AS title,
      (SELECT MAX(seq) FROM events WHERE session_id = created.session_id) AS lastSeq,
      COALESCE(
        (SELECT json_extract(started.body, '$.persona.id') FROM events AS started
          WHERE started.session_id = created.session_id AND started.kind = 'turn_started' AND json_extract(started.body, '$.persona.id') IS NOT NULL
          ORDER BY started.seq DESC LIMIT 1),
        json_extract(created.body, '$.origin.jobId'),
        created.session_id
      ) AS id
    FROM events AS created WHERE created.kind = 'session_created'
  )`;
type BotRow = { id: string; title: string; sessionId: string };

export class Notifications {
  readonly #db: Db;
  readonly #log: EventLog;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  readonly #apns: Apns | null;
  readonly #devices: Devices;
  readonly #closing = new AbortController();
  readonly #unsubscribe: () => void;
  /** The entries that a push channel may still take, so the phone must not collect them yet. */
  readonly #sending = new Set<string>();
  readonly #lastSend = new Map<string, Promise<unknown>>();
  #cursor: number;

  constructor(deps: { home: string; db: Db; log: EventLog; secrets: Secrets; logger: Logger; apns: Apns | null }) {
    this.#db = deps.db;
    this.#log = deps.log;
    this.#secrets = deps.secrets;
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

  devices = (): DeviceView[] => this.#devices.all().map(this.#view);

  register = (id: string, registration: Registration): DeviceView => this.#view(this.#devices.register(id, registration));

  remove = (id: string): boolean => this.#devices.remove(id);

  /** Ignores mutes and quiet hours, because the user asked for this message now. */
  async test(id: string): Promise<Channel | null> {
    const device = this.#devices.get(id);
    return device && this.#deliver(device, TEST_ALERT);
  }

  /**
   * The messages after number `after` that no push channel took. The phone names the last one it showed, so a lost answer loses no message.
   * The phone can ask hours after the event, so the settings of this moment count: quiet hours hold the messages back, and a mute drops them.
   */
  collect(id: string, after: number): { number: number; message: Message }[] | null {
    this.#devices.dropWaiting(id, ({ number, alert }) => number <= after || this.#isSettled(alert) || (this.#devices.get(id)?.mutedBots.includes(alert.bot.id) ?? false));
    const device = this.#devices.get(id);
    if (!device) return null;
    const isHeld = device.quietHours !== null && isQuiet(device.quietHours, new Date());
    return device.waiting
      .filter(({ number, alert }) => !this.#sending.has(keyOf({ id, number })) && (!isHeld || alert.kind === 'test'))
      .map(({ number, alert }) => ({ number, message: messageOf(alert, device.showPreview) }));
  }

  bots = (): BotView[] => this.#db.prepare<[], BotRow>(`${BOTS} GROUP BY id ORDER BY lastSeq DESC LIMIT ${LISTED_BOTS}`).all().map(this.#toBot);

  bot(id: string): BotView | null {
    const row = this.#db.prepare<[string], BotRow>(`${BOTS} WHERE id = ? GROUP BY id`).get(id);
    return row ? this.#toBot(row) : null;
  }

  card(id: string): { sessionId: string } | null {
    const dot = id.indexOf('.');
    const [sessionId, callId] = [id.slice(0, dot), id.slice(dot + 1)];
    const found = this.#db.prepare(`SELECT 1 FROM events WHERE session_id = ? AND kind = 'waiting_approval' AND json_extract(body, '$.callId') = ?`).get(sessionId, callId);
    return found === undefined ? null : { sessionId };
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
    const alert = alertFor(event, () => this.#log.read(event.sessionId).filter(({ seq }) => seq <= event.seq));
    if (!alert) return;
    for (const device of this.#devices.all()) {
      const isSilent = device.mutedBots.includes(alert.bot.id) || (device.quietHours !== null && isQuiet(device.quietHours, new Date(event.at)));
      if (!isSilent) this.#deliver(device, alert).catch((error: unknown) => this.#logger.error('a notification could not be saved', { error: errorMessage(error) }));
    }
  }

  /** Saves the alert before it is sent, so that a stop or a crash in between leaves it for the phone to collect. */
  async #deliver(device: Device, alert: Alert): Promise<Channel> {
    const entry = { id: device.id, number: this.#devices.queue(device, alert) };
    if (this.#senders(device).length === 0) return 'local';
    this.#sending.add(keyOf(entry));
    const earlier = this.#lastSend.get(device.id);
    const sent = Promise.resolve(earlier).then(() => this.#push(entry, alert));
    this.#lastSend.set(device.id, sent.catch(() => {}));
    try {
      return await sent;
    } finally {
      this.#sending.delete(keyOf(entry));
    }
  }

  async #push({ id, number }: Entry, alert: Alert): Promise<Channel> {
    const device = this.#devices.get(id);
    if (!device?.waiting.some((entry) => entry.number === number)) return 'local';
    for (const { channel, send } of this.#senders(device)) {
      if (this.#closing.signal.aborted) break;
      try {
        await send(messageOf(alert, device.showPreview), this.#closing.signal);
        this.#devices.dropWaiting(id, (entry) => entry.number === number);
        return channel;
      } catch (error) {
        this.#logger.error('a notification could not be sent over this channel', { channel, error: errorMessage(error) });
        if (error instanceof DeadToken && device.apnsToken) this.#devices.forgetToken(id, device.apnsToken);
      }
    }
    return 'local';
  }

  #senders({ apnsToken, webhook, quietHours }: Device): Sender[] {
    const apns = this.#apns;
    /* Apple keeps a push for a phone that is off. It must not arrive once quiet hours begin. */
    const expiresAt = () => new Date(Date.now() + (quietHours ? minutesUntilQuiet(quietHours, new Date()) : DAY_MINUTES) * 60_000);
    return [
      ...(apns && apnsToken ? [{ channel: 'apns' as const, send: (message: Message, signal: AbortSignal) => apns.send(apnsToken, message, expiresAt(), signal) }] : []),
      ...(webhook ? [{ channel: 'webhook' as const, send: (message: Message, signal: AbortSignal) => sendToWebhook(webhook, message, signal) }] : []),
    ];
  }

  #view = (device: Device): DeviceView => {
    const { id, apnsToken, webhook, mutedBots, quietHours, showPreview } = device;
    return { id, webhook, mutedBots, quietHours, showPreview, hasApnsToken: apnsToken !== null, channel: this.#senders(device)[0]?.channel ?? 'local' };
  };

  #toBot = ({ id, title, sessionId }: BotRow): BotView => ({ id, name: this.#secrets.redact(withoutPrefix(title)), sessionId });

  #isSettled({ sessionId, callId }: Alert): boolean {
    if (callId === null) return false;
    return this.#db.prepare(`SELECT 1 FROM events WHERE session_id = ? AND kind IN ('approval_decided', 'tool_result') AND json_extract(body, '$.callId') = ? LIMIT 1`).get(sessionId, callId) !== undefined;
  }

  #lastSeq(): number {
    return this.#db.prepare<[], { seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get()?.seq ?? 0;
  }
}

const keyOf = ({ id, number }: Entry) => `${id} ${number}`;
