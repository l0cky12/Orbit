import type { Statement } from 'better-sqlite3';
import { ASK_QUESTION, type SettledCard } from './cards/question/card.js';
import type { AppForm } from './cards/vault-form/app-forms.js';
import type { Db } from './db.js';
import type { AccessTrouble, AssistantBlock, StopReason, ToolSpec, Usage } from './provider.js';
import type { Secrets } from './secrets.js';
import type { UsageLimit } from './usage-limits.js';
import type { Selection } from './selection.js';
import type { VoiceCall } from './voice/call-mode.js';
import { withoutWords, type CallWords } from './voice-calls/words.js';

export type SessionOrigin =
  | { kind: 'chat' }
  | { kind: 'task'; parentSessionId: string; original: string; botId?: string }
  | { kind: 'cron'; jobId: string; scheduledFor: string; botId?: string; restrictedRead?: true }
  | { kind: 'trigger'; jobId: string; source: string; receivedAt: string; botId?: string }
  | { kind: 'room'; roomId: string }
  /** A voice call in the chat `parentSessionId`. Its words never enter the event log. `during` names the call whose action still ran when the caller asked something else. */
  | { kind: 'call'; parentSessionId: string; botId?: string; during?: string }
  | { kind: 'subagent'; parentSessionId: string };
export type RestrictedOrigin = Extract<SessionOrigin, { kind: 'cron' }> & { restrictedRead: true };
export const isRestricted = (origin: SessionOrigin): origin is RestrictedOrigin => origin.kind === 'cron' && origin.restrictedRead === true;

/** Who wrote the text of a turn, when it was not the user. */
export type TurnSource = { kind: 'teammate'; id: string; name: string } | { kind: 'subagent'; id: string; title: string; status: 'completed' | 'failed' | 'stopped' } | MeetingSource;
/** A line of Skydocked about a call. It names the meeting, and the words of the call stay out of the log, which nothing can delete from. */
export type MeetingSource = { kind: 'meeting'; meeting?: string; /** The number of a catch-up in that meeting. Without it, the line is about the report. */ catchUp?: number };
export type Decision = 'approve' | 'deny';
export type ToolStatus = 'ok' | 'error' | 'denied' | 'interrupted' | 'cancelled';
export type TurnStatus = 'completed' | 'failed' | 'cancelled';
export type Persona = { id: string; instructions: string };

/** What one model reply used. Older events do not name the provider. */
export type ModelCall = { usage: Usage; model: string; provider?: string };

/** What the user has to sign in to before this turn can work. `account` is missing when there is none. */
export type AccessNeeded = { trouble: AccessTrouble; provider: string; account?: { id: string; label: string } };

/** `seesUntil` is the place in the log up to which the message can refer to the rest of the chat. A Reply names its topic and has none. */
export type ChatInput = { instruction?: string; seesUntil?: number; text: string; turnId: string; selection?: Selection | undefined; persona?: Persona | undefined; skill?: string | undefined };
/** `outside` marks text that neither the user nor Skydocked wrote. */
export type ChatView = { provider: string; account?: string; seesUntil?: number; outside?: true };
export type EventBody =
  | ({ kind: 'chat_pending'; notice?: string; clarify?: import('./chat-routing.js').Clarification } & ChatInput)
  | { kind: 'review_started'; turnId: string }
  | { kind: 'model_deferred'; turnId: string; retryAt: number }
  /** The rest of the turn runs on this model of the user's own computer. `instead` is the account that would have got the request. */
  | { kind: 'limit_reached'; turnId: string; limit: Pick<UsageLimit, 'kind' | 'tokens'>; model: string; instead: { provider: string; account?: string } }
  | { kind: 'chat_cancel'; turnId: string }
  | { kind: 'session_created'; title: string; origin: SessionOrigin; selection?: Selection | undefined }
  | { kind: 'segment_started'; packRevision?: string; skillRevision?: string; system: string; tools: ToolSpec[]; summary: { text: string; through: number } | null; summaryCall?: ModelCall; memory?: string; offline?: true }
  | { kind: 'turn_started'; turnId: string; text: string; context: string; memory?: string; selection?: Selection | undefined; persona?: Persona; card?: SettledCard; from?: TurnSource; voiceCall?: VoiceCall; userStarted?: true; /** What a request of a chat can see of the other ones, and who gets to see it. */ chat?: ChatView; assisted?: true; /** A cloud computer runs it, never this daemon. */ isRemote?: true }
  | { kind: 'turn_steered'; turnId: string; text: string }
  | { kind: 'assistant_message'; turnId: string; providerAccount?: string; content: AssistantBlock[]; stopReason: StopReason } & ModelCall
  | { kind: 'tool_call'; turnId: string; callId: string; tool: string; input: unknown; computer?: import('./boxes/types.js').Target; revision?: string; policyReason?: string; review?: import('./permissions.js').Review; sharing?: import('./memories/sharing.js').SharingDecision; access: 'safe' | 'needs_approval' | 'rejected' }
  | { kind: 'waiting_approval'; turnId: string; callId: string; reason: string; form?: AppForm }
  | { kind: 'approval_decided'; turnId: string; callId: string; decision: Decision; note: string }
  | { kind: 'tool_started'; turnId: string; callId: string }
  | { kind: 'tool_result'; turnId: string; callId: string; status: ToolStatus; output: string; packRevision?: string }
  | { kind: 'request_rejected'; turnId: string }
  /** In the chat: a call that is over. Its report follows when it is written. */
  | { kind: 'call_ended'; callId: string; startedAt: string; endedAt: string }
  /** In the chat: a request from a call that nobody listens to any more, and then its answer in writing. `text` is empty when there is nothing to say. */
  | { kind: 'call_task'; callId: string; turnId: string }
  | { kind: 'call_result'; callId: string; turnId: string; status: TurnStatus; reason: string; text: string; botId?: string; offline?: true }
  | { kind: 'call_report'; callId: string; text: string }
  /** In the call: what the report used. After it, the words of the call are gone. */
  | ({ kind: 'call_closed' } & ModelCall)
  | { kind: 'turn_ended'; turnId: string; status: TurnStatus; reason: string; failedCall?: ModelCall; access?: AccessNeeded };

type ChatTask = { id: string; parent: string; original: string; bot: string | null; call?: true };
export type AgentEvent = EventBody & { seq: number; sessionId: string; at: string; task?: ChatTask };

type Row = { seq: number; session_id: string; body: string; created_at: string };

const QUESTION_CALL = `kind = 'tool_call' AND json_extract(body, '$.tool') = '${ASK_QUESTION}'`;

/** Of a call, the chat shows the approval cards and the actions, as for any other request. */
export const SHOWN_IN_CHAT = `(kind IN ('tool_call', 'waiting_approval', 'approval_decided', 'tool_started', 'tool_result')
  OR session_id NOT IN (SELECT session_id FROM chat_tasks WHERE call=1))`;

const toEvent = (row: Row): AgentEvent => ({ ...(JSON.parse(row.body) as EventBody), seq: row.seq, sessionId: row.session_id, at: row.created_at });

function withoutThinking(event: AgentEvent): AgentEvent {
  if (event.kind !== 'assistant_message') return event;
  return { ...event, content: event.content.filter((block) => block.type === 'text' || block.type === 'tool_use') };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** How many leading events lie at or below the summary that the last segment of an ordinary chat carries. 0 unless that summary ends exactly one finished turn and every turn before it is closed. */
function summarizedPrefix(events: AgentEvent[]): number {
  const [created] = events;
  const at = events.findLastIndex((event) => event.kind === 'segment_started');
  const segment = events[at];
  if (created?.kind !== 'session_created' || created.origin?.kind !== 'chat' || segment?.kind !== 'segment_started' || !segment.summary) return 0;
  const end = events.findIndex((event) => event.seq === segment.summary?.through);
  if (end < 1 || end > at || events[end]?.kind !== 'turn_ended') return 0;
  let open: string | null = null;
  for (const event of events.slice(0, end + 1)) {
    if (event.kind === 'turn_started') {
      if (open !== null) return 0;
      open = event.turnId;
    } else if (event.kind === 'turn_ended') {
      if (open !== event.turnId) return 0;
      open = null;
    }
  }
  return end + 1;
}

/** An app asks for the report of a call only when the user opens it. */
const withoutReport = (event: AgentEvent): AgentEvent => (event.kind === 'call_report' ? { ...event, text: '' } : event);

const isAboutCall = ({ kind }: AgentEvent) =>
  kind === 'call_ended' || kind === 'call_task' || kind === 'call_result' || kind === 'call_report' || kind === 'call_closed';

function hasValidViewSuffix(events: AgentEvent[]): boolean {
  const [start, ...rest] = events.slice(2).filter((event) => !isAboutCall(event));
  if (!start) return true; // Idle.
  if (start.kind !== 'turn_started') return false;
  return rest.every((event) =>
    event.kind === 'segment_started' || ('turnId' in event && event.kind !== 'turn_started' && event.turnId === start.turnId),
  );
}

/** What the user wrote or picked in this event. Text from teammates, workers and outside events is never theirs. */
export function wordsOfUser(event: AgentEvent): string[] {
  if (event.kind !== 'turn_started') return [];
  // messageOf quotes each model-written question on its own line.
  if (event.card?.state === 'answered') return [event.text.split('\n').filter((line) => !line.startsWith('You asked: ')).join('\n')];
  return event.userStarted && !event.from ? [event.text] : [];
}

/** How many of the newest exchanges elsewhere in its chat a request sees. */
export const EXCHANGES_SEEN = 8;

export class EventLog {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #viewRows;
  readonly #restrictedRun;
  readonly #insertEvent;
  readonly #nextSeq;
  readonly #sessionRows;
  readonly #hasSessionStmt;
  #readChatStmt: Statement<[string, string, number, number], Row> | undefined;
  #chatTaskStmt: Statement<[string], Omit<ChatTask, 'call'> & { call: number }> | undefined;
  readonly #readAllStmt;
  readonly #readTurnStartStmt;
  readonly #readEventStmt;
  readonly #words: CallWords | undefined;
  readonly #listeners = new Set<(sessionId: string) => void>();
  readonly #sessionCache = new Map<string, { events: AgentEvent[]; lastSeq: number; redaction: object }>();

  // A draft is a replaceable snapshot, never part of history or a wake-up for durable log consumers.
  readonly #drafts = new Map<symbol, { root: string; turnId: string; text: string }>();
  readonly #readers = new Set<(root: string) => void>();

  draft(root: string, turnId: string, signal: AbortSignal) {
    const id = Symbol();
    let timer: NodeJS.Timeout | undefined;
    let last = -Infinity;
    let text = '';
    const publish = () => {
      timer = undefined;
      last = performance.now();
      this.#drafts.set(id, { root, turnId, text });
      for (const reader of this.#readers) reader(root);
    };
    let tail = '';
    const close = () => {
      signal.removeEventListener('abort', close);
      clearTimeout(timer);
      this.#drafts.delete(id);
    };
    signal.addEventListener('abort', close);
    return {
      close,
      onText: (delta: string) => {
        if (signal.aborted) return;
        const { clean, unfinished } = this.#secrets.redactCut(tail + delta);
        tail = unfinished;
        if (!clean) return;
        text += clean;
        if (timer) return;
        const wait = last + 40 - performance.now();
        if (wait <= 0) publish();
        else timer = setTimeout(publish, wait);
      },
    };
  }

  watchDrafts(root: string, wake: () => void) {
    const reader = (changed: string) => { if (changed === root) wake(); };
    this.#readers.add(reader);
    return {
      current: () => [...this.#drafts.values()].filter(draft => draft.root === root),
      close: () => this.#readers.delete(reader),
    };
  }

  constructor(db: Db, secrets: Secrets, words?: CallWords) {
    this.#db = db;
    this.#secrets = secrets;
    this.#words = words;
    this.#restrictedRun = db.prepare<[string], { jobId: string; scheduledFor: string }>(`
      SELECT run.routine_id AS jobId, COALESCE(run.scheduled_for, run.started_at) AS scheduledFor
      FROM routine_runs AS run JOIN routine_read_bindings USING (routine_id) WHERE run.session_id = ?`);
    this.#viewRows = db.prepare<{ id: string }, Row & { kind: string }>(`
      SELECT seq, session_id, kind, body, created_at FROM events
      WHERE seq = (SELECT MIN(seq) FROM events WHERE session_id = @id AND seq > 0)
      UNION ALL
      SELECT seq, session_id, kind, body, created_at FROM events
      WHERE session_id = @id AND seq >= (
        SELECT MAX(seq) FROM events WHERE session_id = @id AND seq > 0 AND kind = 'turn_ended'
      )
      ORDER BY seq`);
    this.#insertEvent = db.prepare<[string, string, string, string]>('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    this.#nextSeq = db.prepare<[], number | null>('SELECT max(seq) FROM events').pluck();
    this.#sessionRows = db.prepare<[string, number, number], Row>(
      'SELECT seq, session_id, body, created_at FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    );
    this.#hasSessionStmt = db.prepare<[string], number>('SELECT 1 FROM events WHERE session_id = ? AND seq > 0 LIMIT 1');
    this.#readAllStmt = db.prepare<[number, number], Row>('SELECT seq, session_id, body, created_at FROM events WHERE seq > ? ORDER BY seq LIMIT ?');
    this.#readTurnStartStmt = db.prepare<[string], Row>("SELECT seq, session_id, body, created_at FROM events WHERE kind = 'turn_started' AND json_extract(body, '$.turnId') = ?");
    this.#readEventStmt = db.prepare<[number], Row>('SELECT seq, session_id, body, created_at FROM events WHERE seq = ?');
  }

  append(sessionId: string, bodies: EventBody[]): void {
    this.transaction(() => {
      const isCall = this.#words?.isCall(sessionId) === true;
      for (const body of bodies) {
        const whole = this.#secrets.redactDeep(body);
        const kept = isCall ? withoutWords(whole) : whole;
        const { lastInsertRowid } = this.#insertEvent.run(sessionId, body.kind, JSON.stringify(kept), new Date().toISOString());
        if (kept !== whole) this.#words?.put(lastInsertRowid, sessionId, JSON.stringify(whole));
      }
    });
    queueMicrotask(() => {
      for (const listener of this.#listeners) listener(sessionId);
    });
  }

  /** The place that the next event gets, if no other one comes first. */
  next(): number {
    return (this.#nextSeq.get() ?? 0) + 1;
  }

  transaction<T>(work: () => T): T {
    return this.#db.transaction(work).immediate();
  }

  readForView(sessionId: string, onFullRead?: (events: AgentEvent[]) => void): AgentEvent[] {
    // Creation sets metadata and the last end clears active calls. Only the
    // suffix can affect approvals and status. Never use this for execution.
    // When the fallback reads the whole log, `onFullRead` receives those events
    // so a caller in the same synchronous call need not read them again.
    const rows = this.#viewRows.all({ id: sessionId });
    if (rows[0]?.kind === 'session_created' && rows[1]?.kind === 'turn_ended') {
      const events = this.#load(rows);
      if (events.every((event, i) => event.kind === rows[i]?.kind) && hasValidViewSuffix(events)) return events;
    }
    const events = this.read(sessionId);
    onFullRead?.(events);
    return events;
  }

  readForReply({ sessionId, seq, turnId, status }: Extract<AgentEvent, { kind: 'turn_ended' }>): AgentEvent[] {
    // Reply alerts need creation, the last turn's mode, the latest persona and the last answer.
    const rows = this.#db
      .prepare<{ sessionId: string; seq: number; completed: number }, Row>(`
        SELECT seq, session_id, body, created_at FROM events WHERE seq IN (
          (SELECT MIN(seq) FROM events WHERE session_id = @sessionId AND seq BETWEEN 1 AND @seq),
          (SELECT MAX(seq) FROM events WHERE session_id = @sessionId AND seq BETWEEN 1 AND @seq AND kind = 'turn_started'),
          (SELECT MAX(seq) FROM events WHERE session_id = @sessionId AND seq BETWEEN 1 AND @seq
            AND kind = 'turn_started' AND json_extract(body, '$.persona') IS NOT NULL),
          (SELECT MAX(seq) FROM events WHERE @completed AND session_id = @sessionId AND seq BETWEEN 1 AND @seq
            AND kind = 'assistant_message'),
          -- One failed step is enough to know that the run was not uneventful.
          (SELECT MAX(seq) FROM events WHERE @completed AND session_id = @sessionId AND seq BETWEEN 1 AND @seq
            AND kind = 'tool_result' AND json_extract(body, '$.status') != 'ok')
        ) ORDER BY seq`)
      .all({ sessionId, seq, completed: Number(status === 'completed') });
    const events = this.#load(rows);
    // Compare turn IDs after live redaction, just as lastReply does. An earlier
    // message may match if another turn intervened.
    if (events[0]?.kind === 'session_created' && !events.some((event) => event.kind === 'assistant_message' && event.turnId !== turnId)) return events;
    return this.read(sessionId).filter((event) => event.seq <= seq);
  }

  readForApproval({ sessionId, seq, callId }: Extract<AgentEvent, { kind: 'waiting_approval' }>): AgentEvent[] {
    const rows = this.#db.prepare<[string, number], Row>(`
      SELECT seq, session_id, body, created_at FROM events
      WHERE session_id = ? AND seq BETWEEN 1 AND ?
        AND (json_extract(body, '$.kind') IN ('session_created', 'tool_call')
          OR (json_extract(body, '$.kind') = 'turn_started' AND json_extract(body, '$.persona') IS NOT NULL))
      ORDER BY seq
    `).all(sessionId, seq);
    const relevant: AgentEvent[] = [];
    let matched = false;
    for (const row of rows) {
      const stored = toEvent(row);
      if (stored.kind === 'tool_call') {
        if (matched) continue;
        // Two different stored IDs can match after live redaction.
        const id = typeof stored.callId === 'string' ? this.#secrets.redact(stored.callId) : stored.callId;
        if (id !== callId) continue;
        const call = this.#secrets.redactDeep(stored);
        if (call.kind !== 'tool_call' || call.callId !== callId) continue;
        relevant.push(call);
        matched = true;
      } else {
        relevant.push(this.#secrets.redactDeep(stored));
      }
    }
    return relevant;
  }

  read(sessionId: string, after = 0, limit = -1): AgentEvent[] {
    if (after !== 0 || limit !== -1 || this.#db.inTransaction || this.#words?.isCall(sessionId)) {
      return this.#load(this.#rows(sessionId, after, limit));
    }
    const redaction = this.#secrets.redactionVersion;
    const cached = this.#sessionCache.get(sessionId);
    if (cached && cached.redaction === redaction) {
      const deltaRows = this.#sessionRows.all(sessionId, cached.lastSeq, -1);
      if (deltaRows.length === 0) return cached.events.slice();
      const outcome = { masked: false };
      const delta = this.#load(deltaRows, outcome);
      if (!outcome.masked) {
        for (const event of delta) deepFreeze(event);
        cached.events.push(...delta);
        cached.lastSeq = delta[delta.length - 1]!.seq;
        return cached.events.slice();
      }
      this.#sessionCache.delete(sessionId);
    }
    const outcome = { masked: false };
    const events = this.#load(this.#rows(sessionId, 0, -1), outcome);
    if (!outcome.masked && events.length > 0) {
      if (this.#sessionCache.size >= 16) {
        const oldest = this.#sessionCache.keys().next().value;
        if (oldest !== undefined) this.#sessionCache.delete(oldest);
      }
      for (const event of events) deepFreeze(event);
      this.#sessionCache.set(sessionId, { events: events.slice(), lastSeq: events[events.length - 1]!.seq, redaction });
    }
    return events;
  }

  /** The start of a turn, in whichever session it ran. */
  readTurnStart(turnId: string): AgentEvent[] {
    return this.#load(this.#readTurnStartStmt.all(turnId));
  }

  /**
   * Returns what `read(sessionId)` would, for each step of one advance. The first read takes everything. In an
   * ordinary chat with a summary, later reads keep the finished turns below it and load only newer rows, but only
   * while redaction is unchanged and leaves every newer row as stored. Anything else reads the whole log again,
   * and a read inside a transaction keeps nothing, since its rows may be rolled back.
   * Keep the reader for one advance: the kept events are frozen and shared between its results.
   */
  stepReader(sessionId: string): () => AgentEvent[] {
    let kept: { events: AgentEvent[]; through: number; redaction: object } | undefined;
    return () => {
      const redaction = this.#secrets.redactionVersion;
      if (kept?.redaction === redaction) {
        const newer = { masked: false };
        const events = this.#load(this.#rows(sessionId, kept.through), newer);
        if (!newer.masked) return kept.events.concat(events);
      }
      const all = { masked: false };
      const events = this.#load(this.#rows(sessionId), all);
      const end = all.masked || this.#db.inTransaction ? 0 : summarizedPrefix(events);
      kept = end > 0 ? { events: deepFreeze(events.slice(0, end)), through: events[end - 1]?.seq ?? 0, redaction } : undefined;
      return events;
    };
  }

  /** The only read that sees what was said in a call. */
  #rows(sessionId: string, after = 0, limit = -1): Row[] {
    const rows = this.#sessionRows.all(sessionId, after, limit);
    if (!this.#words?.isCall(sessionId)) return rows;
    const words = this.#words.of(sessionId);
    return rows.map((row) => ({ ...row, body: words.get(row.seq) ?? row.body }));
  }

  /** The other requests of a chat that had a turn last before `until`, with some to spare for those that nobody else can see. Each comes from its start, because an old file or account still decides who can see it. */
  recentChat(sessionId: string, origin: Extract<SessionOrigin, { kind: 'task' }>, until: number): AgentEvent[] {
    const rows = this.#db.prepare<{ sessionId: string; parent: string; bot: string | null; until: number }, Row>(`
      WITH newest AS (
        SELECT e.session_id FROM chat_tasks t CROSS JOIN events e INDEXED BY chat_by_turn ON e.session_id=t.session_id
        WHERE t.parent=@parent AND t.bot IS @bot AND t.call=0 AND t.session_id!=@sessionId AND e.kind IN ('turn_started','chat_pending') AND e.seq<@until
        GROUP BY e.session_id ORDER BY max(e.seq) DESC LIMIT ${2 * EXCHANGES_SEEN}
      )
      SELECT seq, session_id, CASE kind WHEN 'tool_call' THEN json_set(body,'$.input',NULL) WHEN 'tool_result' THEN json_set(body,'$.output','') ELSE body END AS body, created_at FROM events
      WHERE session_id IN (SELECT session_id FROM newest) AND seq<@until
        AND kind IN ('session_created','turn_started','turn_steered','limit_reached','assistant_message','tool_call','tool_result','turn_ended')
      ORDER BY seq`).all({ sessionId, parent: origin.parentSessionId, bot: origin.botId ?? null, until });
    return this.#load(rows);
  }

  /** A chat with its requests and calls, or one request with the rest of its chat. For finding what was said or read, never for replay. */
  readFamily(sessionId: string): AgentEvent[] {
    const root = this.#db.prepare<[string], string>('SELECT parent FROM chat_tasks WHERE session_id = ?').pluck().get(sessionId) ?? sessionId;
    const others = this.#db.prepare<[string, string, string], Row>(`
      SELECT seq, session_id, body, created_at FROM events
      WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent = ?) AND session_id != ?
        AND kind IN ('turn_started', 'tool_call', 'tool_result') ORDER BY seq`).all(root, root, sessionId);
    return [...this.#load(others), ...this.read(sessionId)].sort((one, other) => one.seq - other.seq);
  }

  readEvent(seq: number): AgentEvent[] {
    return this.#load(this.#readEventStmt.all(seq));
  }

  /** Whether a command or an app that a Bot used names this file, so it could have written it. */
  isNamedByCommand(name: string): boolean {
    return this.#db.prepare<[string], number>(`SELECT 1 FROM events WHERE kind = 'tool_call'
      AND (json_extract(body, '$.tool') IN ('run_command', 'run_command_with_network') OR json_extract(body, '$.tool') LIKE 'mcp\\_\\_%' ESCAPE '\\')
      AND instr(json_extract(body, '$.input'), ?) > 0 LIMIT 1`).pluck().get(JSON.stringify(name).slice(1, -1)) !== undefined;
  }

  /** The paths of the files that Bots wrote. */
  writtenFiles(): string[] {
    return this.#db.prepare<[], string>(`SELECT DISTINCT json_extract(body, '$.input.path') FROM events
      WHERE kind = 'tool_call' AND json_extract(body, '$.tool') = 'write_file' AND json_type(body, '$.input.path') = 'text'`).pluck().all();
  }

  /** Engine replay always uses read(), scoped to a single session. */
  readChat(root: string, after = 0, limit = -1): AgentEvent[] {
    const readChat = (this.#readChatStmt ??= this.#db.prepare<[string, string, number, number], Row>(`
      SELECT seq,session_id,body,created_at FROM events
      WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?)
        AND seq>? AND (kind!='session_created' OR json_extract(body,'$.origin.kind') IS NOT 'task') AND ${SHOWN_IN_CHAT}
      ORDER BY seq LIMIT ?`));
    const chatTask = (this.#chatTaskStmt ??= this.#db.prepare<[string], Omit<ChatTask, 'call'> & { call: number }>(
      'SELECT session_id AS id,parent,original,bot,call FROM chat_tasks WHERE session_id=?',
    ));
    const rows = readChat.all(root, root, after, limit);
    const owners = new Map<string, AgentEvent['task']>();
    return this.#load(rows).map(event => {
      if (event.sessionId === root) return withoutReport(event);
      if (!owners.has(event.sessionId)) {
        const found = chatTask.get(event.sessionId);
        if (found) {
          const { call, ...about } = found;
          owners.set(event.sessionId, { ...about, ...(call && { call: true as const }) });
        } else owners.set(event.sessionId, undefined);
      }
      const owner = owners.get(event.sessionId);
      return owner ? { ...event, sessionId: root, task: owner } : event;
    });
  }

  readAll(after: number, limit: number): AgentEvent[] {
    return this.#load(this.#readAllStmt.all(after, limit)).map(withoutReport);
  }

  *approvalEvents(): Generator<AgentEvent> {
    // Rule denials appear only as tool results. Keep global order across sessions.
    const query = this.#db.prepare<[number], Row>(
      `SELECT seq, session_id, body, created_at FROM events
       WHERE seq > ? AND kind IN ('tool_call', 'waiting_approval', 'approval_decided', 'tool_result')
       ORDER BY seq LIMIT 1000`,
    );
    let after = 0;
    for (;;) {
      const rows = query.all(after);
      const last = rows.at(-1);
      if (!last) return;
      yield* this.#load(rows);
      after = last.seq;
    }
  }

  readForQuestionCards(sessionId: string): AgentEvent[] {
    // Call IDs can match after live redaction even when their stored values differ.
    const rows = this.#db.prepare<[string], Row>(`
      SELECT seq, session_id, body, created_at FROM events
      WHERE session_id = ? AND seq > 0 AND (
        (${QUESTION_CALL})
        OR (kind = 'tool_result' AND json_extract(body, '$.status') = 'ok')
        OR (kind = 'turn_started' AND json_extract(body, '$.card') IS NOT NULL)
      )
      ORDER BY seq`).all(sessionId);
    return this.#load(rows);
  }

  /** Return the newest events in chronological order, with the same live redaction as read(). */
  readNewest(sessionId: string, limit: number): AgentEvent[] {
    const rows = this.#db
      .prepare<[string, string, number], Row>(`SELECT seq, session_id, body, created_at FROM events
        WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=? AND call=0)
          AND seq > 0 ORDER BY seq DESC LIMIT ?`)
      .all(sessionId, sessionId, limit);
    return this.#load(rows.reverse());
  }

  #load(rows: Row[], outcome?: { masked: boolean }): AgentEvent[] {
    const stored = rows.map(toEvent);
    const clean = this.#secrets.redactStoredEvents(stored);
    const events = clean === stored ? stored : clean.map(withoutThinking);
    if (outcome) outcome.masked = events !== stored;
    return events.map((event) => this.#withRestriction(event));
  }

  // Redaction also rewrites keys, so a saved secret can spell the marker of a restricted run. Its limits come from the reviewed binding instead.
  #withRestriction(event: AgentEvent): AgentEvent {
    if (event.kind !== 'session_created' || event.origin?.kind === 'chat') return event;
    const run = this.#restrictedRun.get(event.sessionId);
    if (!run) return event;
    const botId = event.origin?.kind === 'cron' ? event.origin.botId : undefined;
    return { ...event, origin: { kind: 'cron', ...run, ...(botId && { botId }), restrictedRead: true } };
  }

  recentSessionIds(limit: number): string[] {
    return this.#db
      .prepare<[number], { session_id: string }>(`SELECT session_id FROM events WHERE kind = 'session_created' AND COALESCE(json_extract(body, '$.origin.kind'), 'chat') NOT IN ('room', 'subagent', 'task', 'call') ORDER BY seq DESC LIMIT ?`)
      .all(limit)
      .map((row) => row.session_id);
  }

  sessionsWithOpenTurn(): string[] {
    return this.#db
      .prepare<[], { session_id: string }>(
        `SELECT session_id FROM events WHERE kind IN ('turn_started', 'turn_ended') GROUP BY session_id
         HAVING SUM(kind = 'turn_started') > SUM(kind = 'turn_ended')`,
      )
      .all()
      .map((row) => row.session_id);
  }

  hasSession(sessionId: string): boolean {
    return this.#hasSessionStmt.get(sessionId) !== undefined;
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
