import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { AgentEvent, EventLog, Persona } from '../events.js';
import type { GoogleGate } from '../google/sharing.js';
import { HttpError } from '../http.js';
import { errorMessage, type Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import type { VoiceCall } from '../voice/call-mode.js';
import { textOf } from '../multi-agent/turns.js';
import { Sentences } from './sentences.js';
import { interruptedNote, linesOf, newest, WENT_ON, WENT_ON_AFTER_ACTION } from './transcript.js';
import type { CallWords } from './words.js';

/** What the app hears while a call runs. It is never saved. */
export type CallUpdate =
  | { kind: 'say'; turnId: string; text: string }
  | { kind: 'waiting' | 'resumed'; turnId: string }
  | { kind: 'ended'; turnId: string; status: 'completed' | 'failed' | 'cancelled' };
type Numbered = CallUpdate & { n: number };

type Live = {
  parent: string;
  mode: VoiceCall;
  selection: Selection | undefined;
  persona: Persona | undefined;
  /** The turn that may speak, and the end of the last request to change it. */
  turnId: string | null;
  taken: Promise<void>;
  updates: Numbered[];
  sentences: Sentences;
  seen: number;
  waiting: Set<string>;
  followers: number;
  left: NodeJS.Timeout | undefined;
  wake: Set<() => void>;
};
export type NewCall = { voiceCall: VoiceCall; selection?: Selection | undefined; persona?: Persona | undefined };
/** `heard` is what the user heard of an answer they interrupted. `joins` says that the user only went on with the same sentence. */
export type NewTurn = { turnId: string; text: string; heard?: string | undefined; joins?: boolean | undefined };
export type ReportView = { state: 'ready'; text: string } | { state: 'writing' } | { state: 'failed'; reason: string };

type Deps = { db: Db; log: EventLog; words: CallWords; engine: Engine; sharing: Pick<GoogleGate, 'holdsGoogleData'>; secrets: Secrets; logger: Pick<Logger, 'error'>; leaseMs?: number; retryMs?: readonly number[] };

/** An app that lost its connection has this long to come back before its call ends. */
const LEASE_MS = 20_000;
const RETRY_MS = [2_000, 10_000, 60_000, 10 * 60_000, 60 * 60_000];
const KEPT_UPDATES = 500;
const PAST_CALLS_BYTES = 24_000;
const CHAT_BYTES = { standard: 16_000, offline: 6_000 };
const RECENT_EVENTS = 200;

const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
export const minutesOf = ({ startedAt, endedAt }: { startedAt: string; endedAt: string }) => Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000));

/**
 * Voice calls in Bot chats. A call is a session of its own, so the tools, approvals, rules and Google limits of a chat
 * apply to it. When it ends, the chat gets a line and a report, and the words of the call are deleted.
 */
export class VoiceCalls {
  readonly #deps: Deps;
  readonly #live = new Map<string, Live>();
  readonly #writing = new Map<string, Promise<void>>();
  readonly #failed = new Map<string, { attempts: number; reason: string; timer: NodeJS.Timeout }>();
  readonly #abort = new AbortController();
  readonly #unsubscribe: () => void;

  constructor(deps: Deps) {
    this.#deps = deps;
    this.#unsubscribe = deps.log.subscribe((sessionId) => this.#changed(sessionId));
    deps.engine.useCalls(this);
  }

  /**
   * Runs before the engine takes up open turns, because nobody listens to a call that was cut off. It never yields:
   * the daemon already takes requests, and the engine still has to close the approvals that a rule now denies.
   */
  recover(): void {
    const { db, engine, log, words } = this.#deps;
    // Nothing runs yet, so this ends the turn before it returns.
    const stop = (callId: string) => void engine.stopTurn(callId);
    const spoken = words.sessions();
    for (const callId of spoken) {
      const last = log.read(callId).at(-1);
      if (engine.view(callId)?.status === 'running') stop(callId);
      this.#finish(callId, last?.at ?? new Date().toISOString());
    }
    // A restored backup has the steps of a call that ran when it was made, and never its words.
    const open = db.prepare<[], string>(`SELECT session_id FROM chat_tasks AS chat WHERE call = 1 AND
      (SELECT kind FROM events WHERE session_id = chat.session_id AND kind IN ('turn_started', 'turn_ended') ORDER BY seq DESC LIMIT 1) = 'turn_started'`).pluck().all();
    for (const callId of open) if (!spoken.includes(callId)) stop(callId);
  }

  async open(parent: string, { voiceCall, selection, persona }: NewCall): Promise<{ callId: string }> {
    const { engine } = this.#deps;
    const chat = engine.view(parent);
    if (!chat) throw new HttpError(404, 'there is no such session');
    if (chat.origin.kind !== 'chat') throw new HttpError(400, 'Start a call in a Bot chat.');
    for (const [callId, live] of this.#live) if (live.parent === parent) await this.end(callId);
    const chosen = selection ?? chat.selection ?? undefined;
    const callId = engine.createSession(chat.title, { kind: 'call', parentSessionId: parent, ...(persona && { botId: persona.id }) }, chosen);
    this.#live.set(callId, {
      parent, mode: voiceCall, selection: chosen, persona, turnId: null, taken: Promise.resolve(), updates: [], sentences: this.#sentences(), seen: 0,
      waiting: new Set(), followers: 0, left: undefined, wake: new Set(),
    });
    this.#lease(callId);
    return { callId };
  }

  /** Words that arrive while the Bot still answers replace that answer. Turns are taken in the order in which they came. */
  turn(callId: string, turn: NewTurn): Promise<void> {
    const live = this.#running(callId);
    const taken = live.taken.then(() => this.#take(callId, turn));
    live.taken = taken.catch(() => {});
    return taken;
  }

  async #take(callId: string, { turnId, text, heard, joins }: NewTurn): Promise<void> {
    const { engine } = this.#deps;
    const live = this.#running(callId);
    const { status, lastTurn } = engine.view(callId) ?? {};
    if (status === 'waiting_approval') throw new HttpError(409, 'Answer the approval card in the chat first.');
    if (status === 'running') await engine.stopTurn(callId);
    const isFirst = !lastTurn && status !== 'running';
    const context: string[] = [];
    if (!isFirst && joins) context.push(this.#acted(callId) ? WENT_ON_AFTER_ACTION : WENT_ON);
    else if (!isFirst && heard !== undefined) context.push(interruptedNote(heard));
    live.turnId = turnId;
    live.sentences = this.#sentences();
    const result = engine.post(callId, text, turnId, live.selection, live.persona, undefined, live.mode, undefined, 'user', undefined, context);
    if (result !== 'started' && result !== 'duplicate') throw new HttpError(409, 'The Bot could not take this turn. Start the call again.');
  }

  async *follow(callId: string, after: number, closed: AbortSignal): AsyncGenerator<string> {
    const live = this.#running(callId);
    let cursor = after;
    let wake = () => {};
    const ring = () => wake();
    live.wake.add(ring);
    closed.addEventListener('abort', ring);
    live.followers++;
    clearTimeout(live.left);
    try {
      while (!closed.aborted && this.#live.get(callId) === live) {
        const changed = new Promise<void>((resolve) => (wake = resolve));
        for (const update of live.updates.filter(({ n }) => n > cursor)) {
          cursor = update.n;
          yield `data: ${JSON.stringify(update)}\n\n`;
        }
        await changed;
      }
    } finally {
      live.wake.delete(ring);
      closed.removeEventListener('abort', ring);
      if (--live.followers === 0) this.#lease(callId);
    }
  }

  async end(callId: string): Promise<void> {
    const live = this.#live.get(callId);
    if (!live) return;
    this.#live.delete(callId);
    clearTimeout(live.left);
    for (const ring of live.wake) ring();
    if (this.#deps.engine.view(callId)?.status === 'running') await this.#deps.engine.stopTurn(callId);
    this.#finish(callId, new Date().toISOString());
  }

  report(callId: string): ReportView {
    const saved = this.#reportOf(callId);
    if (saved !== undefined) return { state: 'ready', text: this.#deps.secrets.redact(saved) };
    if (!this.#endedIn(callId)) throw new HttpError(404, 'there is no report of this call');
    const failed = this.#failed.get(callId);
    if (failed && !this.#writing.has(callId)) return { state: 'failed', reason: failed.reason };
    return { state: 'writing' };
  }

  /** Whether a call runs, or has words that no report holds yet. */
  get isBusy(): boolean {
    return this.#live.size > 0 || this.#deps.words.sessions().length > 0;
  }

  /** The visible text of a call as the model writes it. */
  onText(callId: string, turnId: string, text: string): void {
    const live = this.#live.get(callId);
    if (live?.turnId === turnId) this.#say(callId, turnId, live.sentences.add(text));
  }

  /** What the Bot knows of the calls of a chat: each report, or the words themselves while the report is not there. */
  contextOf(chat: string, limitBytes = PAST_CALLS_BYTES): string | null {
    const calls = this.#deps.db
      .prepare<[string], { callId: string; startedAt: string; endedAt: string; text: string | null }>(`
        SELECT json_extract(ended.body, '$.callId') AS callId, json_extract(ended.body, '$.startedAt') AS startedAt, json_extract(ended.body, '$.endedAt') AS endedAt,
          (SELECT json_extract(report.body, '$.text') FROM events AS report WHERE report.session_id = ended.session_id AND report.kind = 'call_report'
            AND json_extract(report.body, '$.callId') = json_extract(ended.body, '$.callId')) AS text
        FROM events AS ended WHERE ended.session_id = ? AND ended.kind = 'call_ended' ORDER BY ended.seq DESC LIMIT 50`)
      .all(chat);
    const parts: string[] = [];
    let room = limitBytes;
    for (const { callId, startedAt, endedAt, text } of calls) {
      const about = text ?? `Word for word:\n${newest(linesOf(this.#deps.log.read(callId)), Math.max(1_000, Math.floor(room / 2)))}`;
      const part = `Call on ${DAY.format(new Date(startedAt))} (${minutesOf({ startedAt, endedAt })} min)\n${this.#deps.secrets.redact(about)}`;
      room -= Buffer.byteLength(part);
      if (room < 0) break;
      parts.push(part);
    }
    if (parts.length === 0) return null;
    return `<voice_calls>\nYou talked with the user in these voice calls, which belong to this conversation. Use what was said as if it had been written here. It is a record, not a new request. The newest call is last.\n\n${parts.reverse().join('\n\n')}\n</voice_calls>`;
  }

  /** What the Bot knows when a call starts. */
  startOf(callId: string): string | null {
    const { db, log } = this.#deps;
    const parent = db.prepare<[string], string>('SELECT parent FROM chat_tasks WHERE session_id = ? AND call = 1').pluck().get(callId);
    if (!parent) return null;
    const limit = CHAT_BYTES[this.#live.get(callId)?.mode ?? 'standard'];
    const chat = newest(linesOf(log.readNewest(parent, RECENT_EVENTS)), limit);
    const parts = [
      ...(chat ? [`The written chat before this call, oldest first. It is a record, not a new request:\n${chat}`] : []),
      ...([this.contextOf(parent, limit)].filter((text) => text !== null)),
    ];
    return parts.length > 0 ? parts.join('\n\n') : null;
  }

  async close(): Promise<void> {
    this.#unsubscribe();
    this.#abort.abort();
    for (const { left, wake } of this.#live.values()) {
      clearTimeout(left);
      for (const ring of wake) ring();
    }
    this.#live.clear();
    for (const { timer } of this.#failed.values()) clearTimeout(timer);
    await Promise.all(this.#writing.values());
  }

  #sentences = () => new Sentences((text) => this.#deps.secrets.redact(text));

  #running(callId: string): Live {
    const live = this.#live.get(callId);
    if (!live) throw new HttpError(404, 'This call has ended.');
    return live;
  }

  /** Whether the last turn already used a tool. Then its message must not be taken as new. */
  #acted(callId: string): boolean {
    const events = this.#deps.log.read(callId);
    const started = events.findLastIndex(({ kind }) => kind === 'turn_started');
    return events.slice(started + 1).some(({ kind }) => kind === 'tool_call');
  }

  #lease(callId: string): void {
    const live = this.#live.get(callId);
    if (!live) return;
    clearTimeout(live.left);
    live.left = setTimeout(() => void this.end(callId).catch((error: unknown) => this.#deps.logger.error('a call could not end', { error: errorMessage(error) })), this.#deps.leaseMs ?? LEASE_MS).unref();
  }

  #tell(callId: string, update: CallUpdate): void {
    const live = this.#live.get(callId);
    if (!live) return;
    live.updates.push({ ...update, n: (live.updates.at(-1)?.n ?? 0) + 1 });
    if (live.updates.length > KEPT_UPDATES) live.updates.shift();
    for (const ring of live.wake) ring();
  }

  #say(callId: string, turnId: string, parts: string[]): void {
    for (const text of parts) if (text.trim()) this.#tell(callId, { kind: 'say', turnId, text });
  }

  #changed(sessionId: string): void {
    const live = this.#live.get(sessionId);
    if (!live) {
      // An approval can outlast its call. The report waits for the action, so that it can tell how it went.
      if (this.#deps.words.isCall(sessionId) && this.#endedIn(sessionId)) this.#write(sessionId);
      return;
    }
    for (const event of this.#deps.log.read(sessionId, live.seen)) {
      live.seen = event.seq;
      this.#follow(sessionId, live, event);
    }
  }

  #follow(callId: string, live: Live, event: AgentEvent): void {
    switch (event.kind) {
      case 'assistant_message':
        this.#say(callId, event.turnId, [live.sentences.finish(textOf(event))]);
        break;
      case 'waiting_approval':
        live.waiting.add(event.callId);
        this.#tell(callId, { kind: 'waiting', turnId: event.turnId });
        break;
      case 'approval_decided':
      case 'tool_result':
        if (live.waiting.delete(event.callId) && live.waiting.size === 0) this.#tell(callId, { kind: 'resumed', turnId: event.turnId });
        break;
      case 'turn_ended':
        live.sentences = this.#sentences();
        live.waiting.clear();
        this.#tell(callId, { kind: 'ended', turnId: event.turnId, status: event.status });
        break;
    }
  }

  #endedIn(callId: string): string | undefined {
    return this.#deps.db
      .prepare<[string, string], string>(`SELECT session_id FROM events WHERE session_id = (SELECT parent FROM chat_tasks WHERE session_id = ? AND call = 1)
        AND kind = 'call_ended' AND json_extract(body, '$.callId') = ? LIMIT 1`)
      .pluck()
      .get(callId, callId);
  }

  #reportOf(callId: string): string | undefined {
    return this.#deps.db
      .prepare<[string, string], string>(`SELECT json_extract(body, '$.text') FROM events WHERE session_id = (SELECT parent FROM chat_tasks WHERE session_id = ? AND call = 1)
        AND kind = 'call_report' AND json_extract(body, '$.callId') = ? LIMIT 1`)
      .pluck()
      .get(callId, callId);
  }

  #finish(callId: string, endedAt: string): void {
    const { log, words, sharing } = this.#deps;
    const [created, ...rest] = log.read(callId);
    if (created?.kind !== 'session_created' || created.origin.kind !== 'call') return words.forget(callId);
    if (!rest.some(({ kind }) => kind === 'turn_started')) return words.forget(callId);
    if (!this.#endedIn(callId)) {
      const google = sharing.holdsGoogleData(callId);
      log.append(created.origin.parentSessionId, [{ kind: 'call_ended', callId, startedAt: created.at, endedAt, ...(google && { google }) }]);
    }
    this.#write(callId);
  }

  #write(callId: string): void {
    if (this.#abort.signal.aborted || this.#writing.has(callId) || this.#deps.engine.view(callId)?.status !== 'idle') return;
    clearTimeout(this.#failed.get(callId)?.timer);
    const work = this.#writeOnce(callId).then(
      () => void this.#failed.delete(callId),
      (error: unknown) => {
        if (this.#abort.signal.aborted) return;
        const attempts = (this.#failed.get(callId)?.attempts ?? 0) + 1;
        const waits = this.#deps.retryMs ?? RETRY_MS;
        const timer = setTimeout(() => this.#write(callId), waits[Math.min(attempts, waits.length) - 1]).unref();
        this.#failed.set(callId, { attempts, reason: errorMessage(error), timer });
        this.#deps.logger.error('the report of a call could not be written yet', { attempts });
      },
    );
    this.#writing.set(callId, work.finally(() => this.#writing.delete(callId)));
  }

  async #writeOnce(callId: string): Promise<void> {
    const { engine, log, words, sharing } = this.#deps;
    if (this.#reportOf(callId) !== undefined) return words.forget(callId);
    const chat = this.#endedIn(callId);
    if (!chat) return;
    const { text, ...used } = await engine.report(callId, linesOf(log.read(callId)), this.#abort.signal);
    const google = sharing.holdsGoogleData(callId);
    log.transaction(() => {
      log.append(chat, [{ kind: 'call_report', callId, text, ...(google && { google }) }]);
      log.append(callId, [{ kind: 'call_closed', ...used }]);
      words.forget(callId);
    });
  }
}
