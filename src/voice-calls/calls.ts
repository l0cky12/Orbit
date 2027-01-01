import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { AgentEvent, EventBody, EventLog, Persona } from '../events.js';
import { HttpError } from '../http.js';
import { errorMessage, startAttempt, type Attempt, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { cut } from '../output.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import { HUNG_UP, saysNothing, type VoiceCall } from '../voice/call-mode.js';
import { textOf } from '../multi-agent/turns.js';
import { Sentences } from './sentences.js';
import { askedMeanwhile, interruptedNote, linesOf, newest, repeatsAside, saidMeanwhile, WENT_ON, WENT_ON_AFTER_ACTION } from './transcript.js';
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
  log: Attempt;
  parent: string;
  mode: VoiceCall;
  selection: Selection | undefined;
  persona: Persona | undefined;
  main: Line;
  /** `owner` is the turn whose action still ran. */
  aside: (Line & { owner: string | null }) | null;
  /** The end of the last request to take a turn. */
  taken: Promise<void>;
  /** The caller hung up. Turns that came before that still count, and no other one gets in. */
  isEnding: boolean;
  /** Retry ids belong to the whole call, including all side questions. */
  accepted: Set<string>;
  updates: Numbered[];
  followers: number;
  left: NodeJS.Timeout | undefined;
  /** The last event before the caller's app went away. An answer after it was heard by nobody, unless the app comes back. */
  heardThrough: number | null;
  wake: Set<() => void>;
};
export type NewCall = { voiceCall: VoiceCall; selection?: Selection | undefined; persona?: Persona | undefined };
/**
 * `heard` is what the user heard of an answer they interrupted. `joins` says that the user only went on with the same sentence.
 * `aside` leaves an action that still runs, or waits for approval, alone and answers next to it.
 */
export type NewTurn = { turnId: string; text: string; heard?: string | undefined; joins?: boolean | undefined; aside?: boolean | undefined };
export type ReportView = { state: 'ready'; text: string } | { state: 'writing' } | { state: 'failed'; reason: string };

type Deps = {
  db: Db; log: EventLog; words: CallWords; engine: Engine; secrets: Secrets; logger: Logger; leaseMs?: number; retryMs?: readonly number[];
  /** Whether a background worker of a session still runs, or has an answer that the session did not get yet. */
  hasWorker: (sessionId: string) => boolean;
};
type Over = { chat: string; seq: number };

/** An app that lost its connection has this long to come back before its call ends. */
const LEASE_MS = 20_000;
const RETRY_MS = [2_000, 10_000, 60_000, 10 * 60_000, 60 * 60_000];
const KEEP_ACTIONS = 'Do not repeat an action that you already took.';
const KEPT_UPDATES = 500;

const isNote = (event: AgentEvent): event is Extract<AgentEvent, { kind: 'turn_steered' | 'turn_started' }> =>
  (event.kind === 'turn_steered' || event.kind === 'turn_started') && event.text === HUNG_UP;
const PAST_CALLS_BYTES = 24_000;
const CHAT_BYTES = { standard: 16_000, offline: 6_000 };
const RECENT_EVENTS = 200;

/** Built for each call, because the first one takes longer than any other line of the launch. */
const dayOf = (date: Date) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
export const minutesOf = ({ startedAt, endedAt }: { startedAt: string; endedAt: string }) => Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000));

/**
 * Voice calls in Bot chats. A call is a session of its own, so the tools, approvals, rules and Google limits of a chat
 * apply to it. Hanging up ends the call and not its work: a request that is still open goes on, and the chat gets its
 * answer in writing. Then the chat gets a report, and the words of the call are deleted.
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
   * Runs before the engine takes up open turns, so that the ones of a call that was cut off know that nobody listens.
   * It never yields: the daemon already takes requests, and the engine still has to close the approvals that a rule now denies.
   */
  recover(): void {
    const { db, engine, words } = this.#deps;
    // A restored backup has the steps of a call that ran when it was made and never its words, so nobody can go on with it.
    const open = db.prepare<[], string>(`SELECT session_id FROM chat_tasks AS chat WHERE call = 1 AND
      (SELECT kind FROM events WHERE session_id = chat.session_id AND kind IN ('turn_started', 'turn_ended') ORDER BY seq DESC LIMIT 1) = 'turn_started'`).pluck().all();
    // Nothing runs yet, so this ends the turn before it returns.
    for (const sessionId of open) if (words.of(sessionId).size === 0) void engine.stopTurn(sessionId);
    for (const callId of words.sessions()) this.#finish(callId, this.#whole(callId).at(-1)?.at ?? new Date().toISOString());
  }

  async open(parent: string, { voiceCall, selection, persona }: NewCall): Promise<{ callId: string }> {
    const { engine } = this.#deps;
    const chat = engine.view(parent);
    if (!chat) throw new HttpError(404, 'there is no such session');
    if (chat.origin.kind !== 'chat') throw new HttpError(400, 'Start a call in a Bot chat.');
    for (const [callId, live] of this.#live) if (live.parent === parent) await this.end(callId);
    const chosen = selection ?? chat.selection ?? undefined;
    const callId = engine.createSession(chat.title, { kind: 'call', parentSessionId: parent, ...(persona && { botId: persona.id }) }, chosen);
    const live: Live = {
      log: startAttempt(this.#deps.logger, 'voice call', { sessionId: callId, mode: voiceCall, provider: chosen?.provider }),
      parent, mode: voiceCall, selection: chosen, persona, main: this.#line(callId), aside: null, taken: Promise.resolve(), isEnding: false, accepted: new Set(), updates: [], followers: 0, left: undefined, heardThrough: null, wake: new Set(),
    };
    this.#live.set(callId, live);
    live.log.step('opened');
    this.#lease(callId);
    return { callId };
  }

  /** Words that arrive while the Bot still answers replace that answer. Turns are taken in the order in which they came. */
  turn(callId: string, turn: NewTurn): Promise<void> {
    const live = this.#running(callId);
    if (live.isEnding) throw new HttpError(404, 'This call has ended.');
    const taken = live.taken.then(() => this.#take(callId, turn));
    live.taken = taken.catch(() => {});
    return taken;
  }

  async #take(callId: string, turn: NewTurn): Promise<void> {
    const { engine } = this.#deps;
    const live = this.#running(callId);
    if (live.accepted.has(turn.turnId)) return;
    const { status, lastTurn } = engine.view(callId) ?? {};
    if (turn.aside && live.mode === 'standard' && (status === 'running' || status === 'waiting_approval')) return this.#askAside(callId, live, turn);
    if (status === 'waiting_approval') throw new HttpError(409, 'Answer the approval card in the chat first.');
    await this.#quiet(live);
    this.#running(callId);
    if (status === 'running') {
      await engine.stopTurn(callId);
      this.#running(callId);
    }
    const isFirst = !lastTurn && status !== 'running';
    const context: string[] = [];
    if (!isFirst && turn.joins) context.push(this.#acted(callId) ? WENT_ON_AFTER_ACTION : WENT_ON);
    else if (!isFirst && turn.heard !== undefined) context.push(interruptedNote(turn.heard));
    const untold = linesOf(this.#untold(callId));
    if (untold.length > 0) context.push(askedMeanwhile(untold));
    live.aside = null;
    this.#post(live, live.main, turn, context);
  }

  /** An action cannot share its session with another turn. So the question gets a session next to it, which has no tools. */
  async #askAside(callId: string, live: Live, turn: NewTurn): Promise<void> {
    const { engine } = this.#deps;
    await this.#quiet(live);
    this.#running(callId);
    let { aside } = live;
    const context: string[] = [];
    if (aside?.owner === live.main.turnId) {
      if (turn.joins) context.push(WENT_ON);
      else if (turn.heard !== undefined) context.push(interruptedNote(turn.heard));
    } else {
      const { persona, parent } = live;
      const sessionId = engine.createSession(engine.view(callId)?.title ?? '', { kind: 'call', parentSessionId: parent, ...(persona && { botId: persona.id }), during: callId }, live.selection);
      aside = live.aside = { ...this.#line(sessionId), owner: live.main.turnId };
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
    live.accepted.add(turnId);
    live.log.debug('turn accepted', { turnId, sessionId: line.sessionId });
  }

  async *follow(callId: string, after: number, closed: AbortSignal): AsyncGenerator<string> {
    const live = this.#running(callId);
    let cursor = after;
    let wake = () => {};
    const ring = () => wake();
    live.wake.add(ring);
    closed.addEventListener('abort', ring);
    live.followers++;
    live.log.step('connected');
    live.heardThrough = null;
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
      if (--live.followers === 0) {
        if (this.#live.get(callId) === live) live.log.step('connection lost');
        this.#lease(callId);
      }
    }
  }

  /** Ends the call, however that came about. Its open requests go on. */
  async end(callId: string): Promise<void> {
    const live = this.#live.get(callId);
    if (!live) return;
    const wasLost = live.followers === 0;
    live.isEnding = true;
    await live.taken;
    if (!this.#live.delete(callId)) return;
    const said = { outcome: wasLost ? 'connection lost' : 'hang up', count: live.accepted.size };
    if (wasLost) live.log.stopped(said);
    else live.log.finished(said);
    clearTimeout(live.left);
    for (const ring of live.wake) ring();
    this.#writeUnheard(callId, live);
    this.#finish(callId, new Date().toISOString());
    for (const sessionId of this.#sessionsOf(callId)) this.#deps.engine.askAgain(sessionId);
  }

  /** An answer that came while the connection was lost was made to be spoken, and nobody heard it. The Bot writes it for the chat. */
  #writeUnheard(callId: string, { heardThrough, selection, persona, mode }: Live): void {
    const { engine, log } = this.#deps;
    if (heardThrough === null || engine.view(callId)?.status !== 'idle') return;
    const last = log.read(callId, heardThrough).findLast((event) => event.kind === 'turn_ended');
    if (last?.kind !== 'turn_ended' || last.status !== 'completed') return;
    engine.post(callId, HUNG_UP, randomUUID(), selection, persona, undefined, mode === 'offline' ? mode : undefined, undefined, undefined, undefined, [KEEP_ACTIONS]);
  }

  isLive = (sessionId: string): boolean => this.#live.has(sessionId);

  hungUp(sessionId: string, turnId: string): string | null {
    if (!this.#over(this.#mainOf(sessionId))) return null;
    const events = this.#deps.log.read(sessionId);
    return events.some((event) => isNote(event) && event.turnId === turnId) ? null : HUNG_UP;
  }

  report(callId: string): ReportView {
    const saved = this.#reportOf(callId);
    if (saved !== undefined) return { state: 'ready', text: this.#deps.secrets.redact(saved) };
    if (!this.#over(callId)) throw new HttpError(404, 'there is no report of this call');
    const failed = this.#failed.get(callId);
    if (failed && !this.#writing.has(callId)) return { state: 'failed', reason: failed.reason };
    return { state: 'writing' };
  }

  get hasLiveCall(): boolean {
    return this.#live.size > 0;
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
  meanwhile(callId: string): string | null {
    const events = this.#untold(callId);
    return events.some(({ kind }) => kind === 'turn_started') ? saidMeanwhile(linesOf(events)) : null;
  }

  /** What was said on the side since the call itself last got words. The log tells, so it also holds after a hang-up or a restart. */
  #untold(callId: string): AgentEvent[] {
    const { log, words } = this.#deps;
    const since = log.read(callId).findLast(({ kind }) => kind === 'turn_started' || kind === 'turn_steered')?.seq ?? 0;
    return words.asidesOf(callId).flatMap((sessionId) => log.read(sessionId, since)).filter((event) => !isNote(event));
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
      const lines = text === null ? this.#linesOf(callId) : [];
      if (text === null && lines.length === 0) continue;
      const results = text === null ? [] : this.#resultsOf(chat, callId);
      const about = [text ?? `Word for word:\n${newest(lines, Math.max(1_000, Math.floor(room / 2)))}`,
        ...results.map((result) => `What you wrote in the chat after this call:\n${cut(result, Math.floor(room / 2), ' [cut]')}`)].join('\n\n');
      const part = `Call on ${dayOf(new Date(startedAt))} (${minutesOf({ startedAt, endedAt })} min)\n${this.#deps.secrets.redact(about)}`;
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
      ...(during ? [`This call so far, oldest first. The action for its last request has not finished:\n${newest(this.#linesOf(during), limit)}`] : []),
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

  /** Everything said in a call, in order, with the questions on its side. */
  #whole(callId: string): AgentEvent[] {
    return this.#sessionsOf(callId).flatMap((sessionId) => this.#deps.log.read(sessionId)).sort((one, other) => one.seq - other.seq);
  }

  #sessionsOf = (callId: string): string[] => [callId, ...this.#deps.words.asidesOf(callId)];

  /** The call that a question on its side belongs to, or the call itself. */
  #mainOf(sessionId: string): string {
    const [created] = this.#deps.log.read(sessionId, 0, 1);
    return (created?.kind === 'session_created' && created.origin.kind === 'call' && created.origin.during) || sessionId;
  }

  /** What was said once, without the note about the hang-up and the answer that there is nothing to add. */
  #linesOf = (callId: string): string[] =>
    linesOf(this.#whole(callId).filter((event) => !isNote(event) && !repeatsAside(event) && !saysNothing(textOf(event))));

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
    live.heardThrough = this.#deps.engine.view(callId)?.lastSeq ?? null;
    live.left = setTimeout(() => void this.end(callId).catch((error: unknown) => this.#deps.logger.error('a call could not end', describeError(error))), this.#deps.leaseMs ?? LEASE_MS).unref();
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
      if (!this.#deps.words.isCall(sessionId)) return;
      const main = this.#mainOf(sessionId);
      if (!this.#over(main)) return;
      this.#deliver(main);
      this.#write(main);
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

  /** Where the chat says that a call is over. */
  #over(callId: string): Over | undefined {
    return this.#deps.db
      .prepare<[string, string], Over>(`SELECT session_id AS chat, seq FROM events WHERE session_id = (SELECT parent FROM chat_tasks WHERE session_id = ? AND call = 1)
        AND kind = 'call_ended' AND json_extract(body, '$.callId') = ? LIMIT 1`)
      .get(callId, callId);
  }

  #toldOf(chat: string, callId: string): AgentEvent[] {
    const rows = this.#deps.db
      .prepare<[string, string], number>(`SELECT seq FROM events WHERE session_id = ? AND kind IN ('call_task', 'call_result') AND json_extract(body, '$.callId') = ? ORDER BY seq`)
      .pluck()
      .all(chat, callId);
    return rows.flatMap((seq) => this.#deps.log.read(chat, seq - 1, 1));
  }

  #resultsOf = (chat: string, callId: string): string[] => this.#toldOf(chat, callId).flatMap((event) => (event.kind === 'call_result' && event.text ? [event.text] : []));

  /**
   * Tells the chat which requests of a call are still open now that it is over, and how each one ends. It compares the log
   * of the call with what the chat already knows, so a crash at any point neither loses a result nor gives it twice.
   */
  #deliver(callId: string): void {
    const { log } = this.#deps;
    const over = this.#over(callId);
    if (!over) return;
    log.transaction(() => {
      const told = new Set(this.#toldOf(over.chat, callId).flatMap((event) => ('turnId' in event ? [`${event.kind} ${event.turnId}`] : [])));
      const news = this.#sessionsOf(callId).flatMap((sessionId) => {
        const events = log.read(sessionId);
        const [created] = events;
        const botId = created?.kind === 'session_created' && created.origin.kind === 'call' ? created.origin.botId : undefined;
        return events.flatMap((started): EventBody[] => {
          if (started.kind !== 'turn_started') return [];
          const { turnId } = started;
          const ended = events.find((event) => event.kind === 'turn_ended' && event.turnId === turnId);
          if (ended?.kind !== 'turn_ended') return told.has(`call_task ${turnId}`) ? [] : [{ kind: 'call_task', callId, turnId }];
          // The caller was there when it ended.
          if (ended.seq < over.seq || told.has(`call_result ${turnId}`)) return [];
          const said = ended.status === 'completed' ? events.findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId && textOf(event) !== '') : undefined;
          const text = said ? textOf(said) : '';
          return [
            ...(told.has(`call_task ${turnId}`) ? [] : [{ kind: 'call_task' as const, callId, turnId }]),
            {
              kind: 'call_result', callId, turnId, status: ended.status, reason: ended.reason, text: saysNothing(text) ? '' : text,
              ...(botId && { botId }), ...(started.voiceCall === 'offline' && { offline: true as const }),
            },
          ];
        });
      });
      if (news.length > 0) log.append(over.chat, news);
    });
  }

  /** Whether a request, an approval or a background worker of a call is still open. Its report waits, so that it can tell how that went. */
  #isBusy = (callId: string): boolean =>
    this.#sessionsOf(callId).some((sessionId) => this.#deps.engine.view(sessionId)?.status !== 'idle' || this.#deps.hasWorker(sessionId));

  #reportOf(callId: string): string | undefined {
    return this.#deps.db
      .prepare<[string, string], string>(`SELECT json_extract(body, '$.text') FROM events WHERE session_id = (SELECT parent FROM chat_tasks WHERE session_id = ? AND call = 1)
        AND kind = 'call_report' AND json_extract(body, '$.callId') = ? LIMIT 1`)
      .pluck()
      .get(callId, callId);
  }

  #finish(callId: string, endedAt: string): void {
    const { log, words } = this.#deps;
    const [created, ...rest] = log.read(callId);
    if (created?.kind !== 'session_created' || created.origin.kind !== 'call') return words.forget(callId);
    if (!rest.some(({ kind }) => kind === 'turn_started')) return words.forget(callId);
    if (!this.#over(callId)) log.append(created.origin.parentSessionId, [{ kind: 'call_ended', callId, startedAt: created.at, endedAt }]);
    this.#deliver(callId);
    this.#write(callId);
  }

  #write(callId: string): void {
    if (this.#abort.signal.aborted || this.#writing.has(callId) || this.#isBusy(callId)) return;
    clearTimeout(this.#failed.get(callId)?.timer);
    const work = this.#writeOnce(callId).then(
      () => void this.#failed.delete(callId),
      (error: unknown) => {
        if (this.#abort.signal.aborted) return;
        const attempts = (this.#failed.get(callId)?.attempts ?? 0) + 1;
        const waits = this.#deps.retryMs ?? RETRY_MS;
        const timer = setTimeout(() => this.#write(callId), waits[Math.min(attempts, waits.length) - 1]).unref();
        this.#failed.set(callId, { attempts, reason: errorMessage(error), timer });
        this.#deps.logger.error('the report of a call could not be written yet', { sessionId: callId, attempts, ...describeError(error) });
      },
    );
    this.#writing.set(callId, work.finally(() => this.#writing.delete(callId)));
  }

  async #writeOnce(callId: string): Promise<void> {
    const { engine, log, words } = this.#deps;
    if (this.#reportOf(callId) !== undefined) return words.forget(callId);
    const chat = this.#over(callId)?.chat;
    if (!chat) return;
    const { text, ...used } = await engine.report(callId, this.#linesOf(callId), this.#abort.signal);
    log.transaction(() => {
      log.append(chat, [{ kind: 'call_report', callId, text }]);
      log.append(callId, [{ kind: 'call_closed', ...used }]);
      words.forget(callId);
    });
  }
}
