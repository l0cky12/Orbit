import type { Db } from '../db.js';
import type { AgentEvent, EventLog } from '../events.js';
import type { Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import type { Secrets } from '../secrets.js';
import { alertFor, lastReply, messageOf, summaryOf, TEST_ALERT, withoutPrefix, type Alert, type Message } from './alerts.js';
import { DeadToken, type Apns } from './apns.js';
import { Devices, type Device, type RoutineResult } from './devices.js';
import { isQuiet, nextQuietStart, type Registration } from './registration.js';
import { sendToWebhook } from './webhook.js';

const PAGE = 200;
const LISTED_BOTS = 200;
const DAY_MINUTES = 1_440;
/** The most text, in characters, that the Bot list keeps between requests. A longer list is read again each time. */
const KEPT_BOT_TEXT = 64 * 1_024;

export type Channel = 'apns' | 'webhook' | 'local';
export type DeviceView = Omit<Registration, 'apnsToken'> & { id: string; hasApnsToken: boolean; channel: Channel };
export type BotView = { id: string; name: string; sessionId: string };
type Send = (message: Message, signal: AbortSignal, at: Date) => Promise<void>;
const PUSH_CHANNELS = ['apns', 'webhook'] as const;

/* One row for each Bot, with its newest session. SQLite takes the other columns from the row that has the MAX. `botOf` in alerts.ts must agree. */
const BOTS = `
  SELECT id, title, sessionId, MAX(lastSeq) AS lastSeq FROM (
    SELECT created.session_id AS sessionId, json_extract(created.body, '$.title') AS title,
      (SELECT MAX(seq) FROM events WHERE session_id IN (SELECT created.session_id UNION ALL SELECT session_id FROM chat_tasks WHERE parent=created.session_id)) AS lastSeq,
      COALESCE(
        (SELECT json_extract(started.body, '$.persona.id') FROM events AS started
          WHERE started.session_id IN (SELECT created.session_id UNION ALL SELECT session_id FROM chat_tasks WHERE parent=created.session_id) AND started.kind = 'turn_started' AND json_extract(started.body, '$.persona.id') IS NOT NULL
          ORDER BY started.seq DESC LIMIT 1),
        json_extract(created.body, '$.origin.jobId'),
        created.session_id
      ) AS id
    FROM events AS created WHERE created.kind = 'session_created' AND COALESCE(json_extract(created.body, '$.origin.kind'), 'chat') NOT IN ('room', 'subagent', 'task', 'call')
  )`;
type BotRow = { id: string; title: string; sessionId: string };
/** The Bot rows as of one state of the database. `local` counts the changes of this connection, `external` those of every other connection. */
type KeptBots = { local: bigint; external: bigint; rows: readonly BotRow[] };
type Comparison = { routineId: string; value: string | null; generation: string | null };

const isMuted = ({ mutedBots }: Device, { kind, bot }: Alert) => kind !== 'test' && mutedBots.includes(bot.id);
const isAsleep = ({ quietHours }: Device, { kind }: Alert, at = new Date()) => kind !== 'test' && quietHours !== null && isQuiet(quietHours, at);
const isSilent = (device: Device, alert: Alert, at = new Date()) => isMuted(device, alert) || isAsleep(device, alert, at);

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
  #kept: KeptBots | null = null;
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

  skipImportedHistory(): void {
    this.#cursor = this.#lastSeq();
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
   * The messages that no push channel took. The phone names the ones it showed, so a lost answer loses no message.
   * The phone can ask hours after the event, so the settings of this moment count: quiet hours hold the messages back, and a mute drops them.
   */
  collect(id: string, shown: readonly string[] = []): { entry: string; message: Message }[] | null {
    this.#devices.dropWaiting(id, ({ entry, alert }) => shown.includes(entry) || this.#isSettled(alert) || (this.#devices.get(id)?.mutedBots.includes(alert.bot.id) ?? false));
    const device = this.#devices.get(id);
    if (!device) return null;
    return device.waiting
      .filter(({ entry, alert, held }) => !held && !this.#sending.has(entry) && !isSilent(device, alert))
      .map(({ entry, alert }) => ({ entry, message: messageOf(alert, device.showPreview) }));
  }

  /** Gives each phone what its quiet hours held back, as one message. Approvals that were decided meanwhile are left out. */
  tick(): void {
    for (const device of this.#devices.all()) {
      const held = device.waiting.filter((waiting) => waiting.held);
      if (!held.length || (device.quietHours && isQuiet(device.quietHours, new Date()))) continue;
      const alerts = held.map(({ alert }) => alert).filter((alert) => !isMuted(device, alert) && !this.#isSettled(alert));
      const [only] = alerts;
      if (only) this.#send(device, alerts.length === 1 ? only : summaryOf(alerts));
      this.#devices.dropWaiting(device.id, ({ entry }) => held.some((waiting) => waiting.entry === entry));
    }
  }

  bots = (): BotView[] => this.#botRows().map(this.#toBot);

  bot(id: string): BotView | null {
    const row = this.#db.prepare<[string], BotRow>(`${BOTS} WHERE id = ? GROUP BY id`).get(id);
    return row ? this.#toBot(row) : null;
  }

  card(id: string): { sessionId: string } | null {
    const dot = id.indexOf('.');
    const [sessionId, callId] = [id.slice(0, dot), id.slice(dot + 1)];
    const found = this.#db.prepare(`SELECT 1 FROM events WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?) AND kind = 'waiting_approval' AND json_extract(body, '$.callId') = ?`).get(sessionId, sessionId, callId);
    return found === undefined ? null : { sessionId };
  }

  /**
   * The phone asks for this list each time it comes back, and the query reads every chat. A list stays valid until a change reaches the database,
   * and a change never goes unseen: `total_changes` counts the writes of this connection, `data_version` those of any other.
   * Inside a transaction nothing is kept or reused, because its writes can still be rolled back, and a rollback does not undo the count.
   * The rows stay as the database gave them, so a title is redacted again for each request.
   */
  #botRows(): readonly BotRow[] {
    const read = () => this.#db.prepare<[], BotRow>(`${BOTS} GROUP BY id ORDER BY lastSeq DESC LIMIT ${LISTED_BOTS}`).all();
    if (this.#db.inTransaction) return read();
    const version = this.#db.prepare<[], { local: bigint; external: bigint }>('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version').safeIntegers().get();
    if (!version) return read();
    const { local, external } = version;
    if (this.#kept?.local === local && this.#kept.external === external) return this.#kept.rows;
    const rows = read();
    /* A value that is not text has no length, so its sum is NaN and the list is not kept. */
    this.#kept = rows.reduce((text, { id, title, sessionId }) => text + id.length + title.length + sessionId.length, 0) <= KEPT_BOT_TEXT ? { local, external, rows } : null;
    return rows;
  }

  #readNew(): void {
    try {
      if (this.#devices.all().length === 0 && !this.#db.prepare('SELECT 1 FROM routine_alerts LIMIT 1').get()) this.#cursor = this.#lastSeq();
      for (let page = this.#log.readAll(this.#cursor, PAGE); page.length > 0; page = this.#log.readAll(this.#cursor, PAGE)) {
        for (const event of page) {
          this.#cursor = event.seq;
          this.#announce(event);
        }
      }
    } catch (error) {
      this.#logger.error('new events could not be read for notifications', describeError(error));
    }
  }

  #announce(event: AgentEvent): void {
    let events: AgentEvent[] | undefined;
    const read = () => {
      if (event.kind === 'turn_ended') return events ??= this.#log.readForReply(event);
      if (event.kind === 'waiting_approval') return events ??= this.#log.readForApproval(event);
      if (event.kind === 'call_result') return events ??= this.#log.read(event.sessionId, 0, 1);
      return [];
    };
    const comparison = event.kind === 'turn_ended' ? this.#recordResult(event, read) : undefined;
    const devices = this.#devices.all();
    if (!devices.length) return;
    const alert = alertFor(event, read);
    if (!alert || (event.kind === 'turn_ended' && event.status === 'failed' && this.#failedBefore(event))) return;
    for (const device of devices) {
      if (comparison && device.routineGenerations?.[comparison.routineId] === comparison.generation) continue;
      if (isMuted(device, alert)) continue;
      if (isAsleep(device, alert, new Date(event.at))) this.#devices.queue(device.id, alert, comparison, true);
      else this.#send(device, alert, comparison);
    }
  }

  #send(device: Device, alert: Alert, result?: RoutineResult): void {
    this.#deliver(device, alert, result).catch((error: unknown) => this.#logger.error('a notification could not be saved', describeError(error)));
  }

  /** The run before this one failed for the same reason, and the user heard about that. */
  #failedBefore({ sessionId, turnId, reason }: Extract<AgentEvent, { kind: 'turn_ended' }>): boolean {
    const before = this.#db.prepare<[string, string], { status: string; reason: string }>(`
      SELECT json_extract(ended.body, '$.status') AS status, json_extract(ended.body, '$.reason') AS reason
      FROM routine_runs AS run
      JOIN routine_runs AS earlier ON earlier.routine_id = run.routine_id AND earlier.rowid < run.rowid
      JOIN events AS ended ON ended.session_id = earlier.session_id AND ended.kind = 'turn_ended' AND json_extract(ended.body, '$.turnId') = earlier.id
      WHERE run.id = ? AND run.session_id = ? ORDER BY earlier.rowid DESC LIMIT 1`).get(turnId, sessionId);
    return before?.status === 'failed' && this.#secrets.redact(before.reason) === reason;
  }

  #recordResult(event: Extract<AgentEvent, { kind: 'turn_ended' }>, read: () => AgentEvent[]): RoutineResult | undefined {
    const { turnId, sessionId, status } = event;
    if (status === 'cancelled') return;
    const before = this.#db.prepare<[string, string], Comparison>(`
      SELECT alerts.routine_id AS routineId, alerts.value, alerts.generation
      FROM routine_runs AS run JOIN routine_alerts AS alerts ON alerts.routine_id = run.routine_id
      WHERE run.id = ? AND run.session_id = ?
    `).get(turnId, sessionId);
    if (!before) return;
    const text = status === 'completed' ? lastReply(read(), turnId) : '';
    const value = text.trim() ? text : null;
    const generation = value === null ? null : value === before.value ? before.generation ?? turnId : turnId;
    this.#db.transaction(() => {
      if (generation !== before.generation) this.#db.prepare('UPDATE routine_alerts SET value = ?, generation = ? WHERE routine_id = ?').run(value, generation, before.routineId);
      if (generation !== null) this.#db.prepare('UPDATE routine_runs SET alert_generation = ? WHERE id = ?').run(generation, turnId);
    })();
    return generation === null ? undefined : { routineId: before.routineId, generation };
  }

  /** Saves the alert before it is sent, so that a stop or a crash in between leaves it for the phone to collect. */
  async #deliver({ id }: Device, alert: Alert, result?: RoutineResult): Promise<Channel> {
    const entry = this.#devices.queue(id, alert, result);
    this.#sending.add(entry);
    const sent = Promise.resolve(this.#lastSend.get(id)).then(() => this.#push(id, entry));
    this.#lastSend.set(id, sent.catch(() => {}));
    try {
      return await sent;
    } finally {
      this.#sending.delete(entry);
    }
  }

  /** Reads the settings again before each channel, because an earlier send can take seconds, and the user can change them meanwhile. */
  async #push(id: string, entry: string): Promise<Channel> {
    for (const channel of PUSH_CHANNELS) {
      const device = this.#devices.get(id);
      const alert = device?.waiting.find((other) => other.entry === entry)?.alert;
      if (!device || !alert || this.#closing.signal.aborted) break;
      if (this.#isSettled(alert)) {
        this.#devices.dropWaiting(id, (other) => other.entry === entry);
        break;
      }
      const at = new Date();
      if (isAsleep(device, alert, at)) this.#devices.hold(id, entry);
      if (isSilent(device, alert, at)) break;
      const send = this.#senders(device)[channel];
      if (!send) continue;
      try {
        await send(messageOf(alert, device.showPreview), this.#closing.signal, at);
      } catch (error) {
        this.#logger.error('a notification could not be sent over this channel', { channel, ...describeError(error) });
        if (error instanceof DeadToken && device.apnsToken) this.#devices.forgetToken(id, device.apnsToken);
        continue;
      }
      this.#devices.dropWaiting(id, (other) => other.entry === entry);
      return channel;
    }
    return 'local';
  }

  #senders({ apnsToken, webhook, quietHours }: Device): Partial<Record<Channel, Send>> {
    const apns = this.#apns;
    /* Apple keeps a push for a phone that is off. It must not arrive once quiet hours begin. */
    const expiresAt = (at: Date) => quietHours ? nextQuietStart(quietHours, at) : new Date(at.getTime() + DAY_MINUTES * 60_000);
    return {
      ...(apns && apnsToken && { apns: (message: Message, signal: AbortSignal, at: Date) => apns.send(apnsToken, message, expiresAt(at), signal) }),
      ...(webhook && { webhook: (message: Message, signal: AbortSignal) => sendToWebhook(webhook, message, signal) }),
    };
  }

  #view = (device: Device): DeviceView => {
    const { id, apnsToken, webhook, mutedBots, quietHours, showPreview } = device;
    return { id, webhook, mutedBots, quietHours, showPreview, hasApnsToken: apnsToken !== null, channel: PUSH_CHANNELS.find((channel) => this.#senders(device)[channel]) ?? 'local' };
  };

  #toBot = ({ id, title, sessionId }: BotRow): BotView => ({ id, name: this.#secrets.redact(withoutPrefix(title)), sessionId });

  #isSettled({ kind, sessionId, callId }: Alert): boolean {
    if (callId === null || kind === 'summary') return false;
    return this.#db.prepare(`SELECT 1 FROM events WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?) AND kind IN ('approval_decided', 'tool_result') AND json_extract(body, '$.callId') = ? LIMIT 1`).get(sessionId, sessionId, callId) !== undefined;
  }

  #lastSeq(): number {
    return this.#db.prepare<[], { seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get()?.seq ?? 0;
  }
}
