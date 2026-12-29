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
import { askedMeanwhile, interruptedNote, linesOf, newest, saidMeanwhile, WENT_ON, WENT_ON_AFTER_ACTION } from './transcript.js';
import type { CallWords } from './words.js';

/** What the app hears while a call runs. It is never saved. */
export type CallUpdate =
  | { kind: 'say'; turnId: string; text: string }
  /** The answer waits for an approval, waits for a tool, or goes on. */
  | { kind: 'waiting' | 'acting' | 'resumed'; turnId: string }
  | { kind: 'ended'; turnId: string; status: 'completed' | 'failed' | 'cancelled' };
type Numbered = CallUpdate & { n: number };

/** One line of answers. A call has its own, and a second one while the caller asks something on the side. */
type Line = {
  sessionId: string;
  /** The turn that may speak. */
  turnId: string | null;
  sentences: Sentences;
  seen: number;
  waiting: Set<string>;
  acting: Set<string>;
};
type Live = {
  parent: string;
  mode: VoiceCall;
  selection: Selection | undefined;
  persona: Persona | undefined;
  main: Line;
  /** `owner` is the turn whose action still ran. It was told everything up to `told`. */
  aside: (Line & { owner: string | null; told: number }) | null;
  /** The end of the last request to take a turn. */
  taken: Promise<void>;
  updates: Numbered[];
  followers: number;
  left: NodeJS.Timeout | undefined;
  wake: Set<() => void>;
};
export type NewCall = { voiceCall: VoiceCall; selection?: Selection | undefined; persona?: Persona | undefined };
/**
 * `heard` is what the user heard of an answer they interrupted. `joins` says that the user only went on with the same sentence.
 * `aside` leaves an action that still runs, or waits for approval, alone and answers next to it.
 */
export type NewTurn = { turnId: string; text: string; heard?: string | undefined; joins?: boolean | undefined; aside?: boolean | undefined };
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
    const { db, engine, words } = this.#deps;
    // Nothing runs yet, so this ends the turn before it returns.
    const stop = (callId: string) => void engine.stopTurn(callId);
    const spoken = words.sessions().map((callId) => ({ callId, endedAt: this.#whole(callId).at(-1)?.at ?? new Date().toISOString() }));
    for (const { callId } of spoken) if (engine.view(callId)?.status === 'running') stop(callId);
    // Questions on the side of a call, and a restored backup, which has the steps of a call that ran when it was made and never its words.
    const open = db.prepare<[], string>(`SELECT session_id FROM chat_tasks AS chat WHERE call = 1 AND
      (SELECT kind FROM events WHERE session_id = chat.session_id AND kind IN ('turn_started', 'turn_ended') ORDER BY seq DESC LIMIT 1) = 'turn_started'`).pluck().all();
    for (const callId of open) if (!spoken.some((call) => call.callId === callId)) stop(callId);
    for (const { callId, endedAt } of spoken) this.#finish(callId, endedAt);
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
      parent, mode: voiceCall, selection: chosen, persona, main: this.#line(callId), aside: null, taken: Promise.resolve(), updates: [], followers: 0, left: undefined, wake: new Set(),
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

  async #take(callId: string, turn: NewTurn): Promise<void> {
    const { engine, log } = this.#deps;
    const live = this.#running(callId);
    const { status, lastTurn } = engine.view(callId) ?? {};
    if (turn.aside && live.mode === 'standard' && (status === 'running' || status === 'waiting_approval')) return this.#askAside(callId, live, turn);
    if (status === 'waiting_approval') throw new HttpError(409, 'Answer the approval card in the chat first.');
    await this.#quiet(live);
    if (status === 'running') await engine.stopTurn(callId);
    const isFirst = !lastTurn && status !== 'running';
    const context: string[] = [];
    if (!isFirst && turn.joins) context.push(this.#acted(callId) ? WENT_ON_AFTER_ACTION : WENT_ON);
    else if (!isFirst && turn.heard !== undefined) context.push(interruptedNote(turn.heard));
    const untold = live.aside ? linesOf(log.read(live.aside.sessionId, live.aside.told)) : [];
    if (untold.length > 0) context.push(askedMeanwhile(untold));
    live.aside = null;
    this.#post(live, live.main, turn, context);
  }

  /** An action cannot share its session with another turn. So the question gets a session next to it, which has no tools. */
  async #askAside(callId: string, live: Live, turn: NewTurn): Promise<void> {
    const { engine } = this.#deps;
    await this.#quiet(live);
    let { aside } = live;
    const context: string[] = [];
    if (aside?.owner === live.main.turnId) {
      if (turn.joins) context.push(WENT_ON);
      else if (turn.heard !== undefined) context.push(interruptedNote(turn.heard));
    } else {
      const { persona, parent } = live;
      const sessionId = engine.createSession(engine.view(callId)?.title ?? '', { kind: 'call', parentSessionId: parent, ...(persona && { botId: persona.id }), during: callId }, live.selection);
      aside = live.aside = { ...this.#line(sessionId), owner: live.main.turnId, told: 0 };
    }
    this.#post(live, aside, turn, context);
  }

  async #quiet({ aside }: Live): Promise<void> {
    const { engine } = this.#deps;
    if (aside && engine.view(aside.sessionId)?.status === 'running') await engine.stopTurn(aside.sessionId);
  }

  #post(live: Live, line: Line, { turnId, text }: NewTurn, context: string[]): void {
    line.turnId = turnId;
    line.sentences = this.#sentences();
    const result = this.#deps.engine.post(line.sessionId, text, turnId, live.selection, live.persona, undefined, live.mode, undefined, 'user', undefined, context);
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
    await this.#quiet(live);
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
  onText(sessionId: string, turnId: string, text: string): void {
    const { callId, line } = this.#lineOf(sessionId) ?? {};
    if (callId && line?.turnId === turnId) this.#say(callId, turnId, line.sentences.add(text, this.#live.get(callId)?.mode));
  }

  /** What the caller said on the side of the request that now goes on. Without it, the Bot would agree to a change and never make it. */
  meanwhile(callId: string, turnId: string): string | null {
    const aside = this.#live.get(callId)?.aside;
    if (aside?.owner !== turnId) return null;
    const events = this.#deps.log.read(aside.sessionId, aside.told);
    if (!events.some(({ kind }) => kind === 'turn_started')) return null;
    aside.told = events.at(-1)?.seq ?? aside.told;
    return saidMeanwhile(linesOf(events));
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
      const lines = text === null ? linesOf(this.#whole(callId)) : [];
      if (text === null && lines.length === 0) continue;
      const about = text ?? `Word for word:\n${newest(lines, Math.max(1_000, Math.floor(room / 2)))}`;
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
    const [created] = log.read(callId, 0, 1);
    const during = created?.kind === 'session_created' && created.origin.kind === 'call' ? created.origin.during : undefined;
    const limit = CHAT_BYTES[this.#live.get(callId)?.mode ?? 'standard'];
    const chat = newest(linesOf(log.readNewest(parent, RECENT_EVENTS)), limit);
    const parts = [
      ...(chat ? [`The written chat before this call, oldest first. It is a record, not a new request:\n${chat}`] : []),
      ...([this.contextOf(parent, limit)].filter((text) => text !== null)),
      ...(during ? [`This call so far, oldest first. The action for its last request has not finished:\n${newest(linesOf(this.#whole(during)), limit)}`] : []),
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

  #sentences = () => new Sentences((text) => this.#deps.secrets.redactCut(text).clean);

  #line = (sessionId: string): Line => ({ sessionId, turnId: null, sentences: this.#sentences(), seen: 0, waiting: new Set(), acting: new Set() });

  #lineOf(sessionId: string): { callId: string; line: Line } | undefined {
    for (const [callId, { main, aside }] of this.#live) {
      if (main.sessionId === sessionId) return { callId, line: main };
      if (aside?.sessionId === sessionId) return { callId, line: aside };
    }
    return undefined;
  }

  /** Everything said in a call, in order, with the questions on its side. What the main line was told of them would repeat it. */
  #whole(callId: string): AgentEvent[] {
    const { log, words } = this.#deps;
    return [callId, ...words.asidesOf(callId)].flatMap((sessionId) => log.read(sessionId)).filter(({ kind }) => kind !== 'turn_steered').sort((one, other) => one.seq - other.seq);
  }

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
    const { callId, line } = this.#lineOf(sessionId) ?? {};
    if (!callId || !line) {
      // An approval can outlast its call. The report waits for the action, so that it can tell how it went.
      if (this.#deps.words.isCall(sessionId) && this.#endedIn(sessionId)) this.#write(sessionId);
      return;
    }
    for (const event of this.#deps.log.read(sessionId, line.seen)) {
      line.seen = event.seq;
      this.#follow(callId, line, event);
    }
  }

  #follow(callId: string, line: Line, event: AgentEvent): void {
    const { waiting, acting } = line;
    const state = () => (waiting.size > 0 ? 'waiting' : acting.size > 0 ? 'acting' : 'resumed');
    const before = state();
    switch (event.kind) {
      case 'assistant_message':
        this.#say(callId, event.turnId, [line.sentences.finish(textOf(event))]);
        break;
      case 'waiting_approval':
        waiting.add(event.callId);
        break;
      case 'approval_decided':
        waiting.delete(event.callId);
        break;
      case 'tool_started':
        acting.add(event.callId);
        break;
      case 'tool_result':
        waiting.delete(event.callId);
        acting.delete(event.callId);
        break;
      case 'turn_ended':
        line.sentences = this.#sentences();
        waiting.clear();
        acting.clear();
        this.#tell(callId, { kind: 'ended', turnId: event.turnId, status: event.status });
        return;
    }
    if ('turnId' in event && state() !== before) this.#tell(callId, { kind: state(), turnId: event.turnId });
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
    const { text, ...used } = await engine.report(callId, linesOf(this.#whole(callId)), this.#abort.signal);
    const google = sharing.holdsGoogleData(callId);
    log.transaction(() => {
      log.append(chat, [{ kind: 'call_report', callId, text, ...(google && { google }) }]);
      log.append(callId, [{ kind: 'call_closed', ...used }]);
      words.forget(callId);
    });
  }
}
