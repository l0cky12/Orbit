import { isDeepStrictEqual } from 'node:util';
import { ASK_QUESTION, type SettledCard } from './cards/question/card.js';
import type { Db } from './db.js';
import type { AssistantBlock, StopReason, ToolSpec, Usage } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Selection } from './selection.js';
import type { VoiceCall } from './voice/call-mode.js';

export type SessionOrigin =
  | { kind: 'chat' }
  | { kind: 'task'; parentSessionId: string; original: string; botId?: string }
  | { kind: 'cron'; jobId: string; scheduledFor: string; botId?: string; restrictedRead?: true }
  | { kind: 'trigger'; jobId: string; source: string; receivedAt: string; botId?: string }
  | { kind: 'room'; roomId: string }
  | { kind: 'subagent'; parentSessionId: string };
export type RestrictedOrigin = Extract<SessionOrigin, { kind: 'cron' }> & { restrictedRead: true };
export const isRestricted = (origin: SessionOrigin): origin is RestrictedOrigin => origin.kind === 'cron' && origin.restrictedRead === true;

/** Who wrote the text of a turn, when it was not the user. */
export type TurnSource = { kind: 'teammate'; id: string; name: string } | { kind: 'subagent'; id: string; title: string; status: 'completed' | 'failed' | 'stopped' };
export type Decision = 'approve' | 'deny';
export type ToolStatus = 'ok' | 'error' | 'denied' | 'interrupted' | 'cancelled';
export type TurnStatus = 'completed' | 'failed' | 'cancelled';
export type Persona = { id: string; instructions: string };

/** What one model reply used. Older events do not name the provider. */
export type ModelCall = { usage: Usage; model: string; provider?: string };

/** `google` marks an event whose content came from, or was made with, data from a built-in Google service. */
export type ChatInput = { instruction?: string; text: string; turnId: string; selection?: Selection | undefined; persona?: Persona | undefined; skill?: string | undefined };
export type EventBody =
  | ({ kind: 'chat_pending'; notice?: string; clarify?: import('./chat-routing.js').Clarification } & ChatInput)
  | { kind: 'model_deferred'; turnId: string; retryAt: number }
  | { kind: 'chat_cancel'; turnId: string }
  | { kind: 'session_created'; title: string; origin: SessionOrigin; selection?: Selection | undefined }
  | { kind: 'segment_started'; packRevision?: string; system: string; tools: ToolSpec[]; summary: { text: string; through: number } | null; summaryCall?: ModelCall; memory?: string; offline?: true; google?: true }
  | { kind: 'turn_started'; turnId: string; text: string; context: string; memory?: string; selection?: Selection | undefined; persona?: Persona; card?: SettledCard; from?: TurnSource; voiceCall?: VoiceCall; userStarted?: true; assisted?: true; google?: true }
  | { kind: 'turn_steered'; turnId: string; text: string }
  | { kind: 'assistant_message'; turnId: string; content: AssistantBlock[]; stopReason: StopReason; google?: true } & ModelCall
  | { kind: 'tool_call'; turnId: string; callId: string; tool: string; input: unknown; revision?: string; policyReason?: string; review?: import('./permissions.js').Review; access: 'safe' | 'needs_approval' | 'rejected' }
  | { kind: 'waiting_approval'; turnId: string; callId: string; reason: string }
  | { kind: 'approval_decided'; turnId: string; callId: string; decision: Decision; note: string }
  | { kind: 'tool_started'; turnId: string; callId: string }
  | { kind: 'tool_result'; turnId: string; callId: string; status: ToolStatus; output: string; packRevision?: string; google?: true }
  | { kind: 'request_rejected'; turnId: string }
  | { kind: 'turn_ended'; turnId: string; status: TurnStatus; reason: string; failedCall?: ModelCall };

export type AgentEvent = EventBody & { seq: number; sessionId: string; at: string; task?: { id: string; parent: string; original: string; bot: string | null } };

type Row = { seq: number; session_id: string; body: string; created_at: string };

const QUESTION_CALL = `kind = 'tool_call' AND json_extract(body, '$.tool') = '${ASK_QUESTION}'`;

const toEvent = (row: Row): AgentEvent => ({ ...(JSON.parse(row.body) as EventBody), seq: row.seq, sessionId: row.session_id, at: row.created_at });

function withoutThinking(event: AgentEvent): AgentEvent {
  if (event.kind !== 'assistant_message') return event;
  return { ...event, content: event.content.filter((block) => block.type === 'text' || block.type === 'tool_use') };
}

function hasValidViewSuffix(events: AgentEvent[]): boolean {
  const start = events[2];
  if (!start) return true; // Idle.
  if (start.kind !== 'turn_started') return false;
  return events.slice(3).every((event) =>
    event.kind === 'segment_started' || ('turnId' in event && event.kind !== 'turn_started' && event.turnId === start.turnId),
  );
}

export class EventLog {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #viewRows;
  readonly #restrictedRun;
  readonly #listeners = new Set<(sessionId: string) => void>();

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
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
  }

  append(sessionId: string, bodies: EventBody[]): void {
    const insert = this.#db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    this.transaction(() => {
      for (const body of bodies) insert.run(sessionId, body.kind, JSON.stringify(this.#secrets.redactDeep(body)), new Date().toISOString());
    });
    queueMicrotask(() => {
      for (const listener of this.#listeners) listener(sessionId);
    });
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
            AND kind = 'assistant_message')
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
    return this.#load(
      this.#db
        .prepare<[string, number, number], Row>('SELECT seq, session_id, body, created_at FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(sessionId, after, limit),
    );
  }

  /** The only merged read. Engine replay always uses read(), scoped to a single session. */
  readChat(root: string, after = 0, limit = -1): AgentEvent[] {
    const rows = this.#db.prepare<[string,string,number,number], Row>(`
      SELECT seq,session_id,body,created_at FROM events
      WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?)
        AND seq>? AND (kind!='session_created' OR json_extract(body,'$.origin.kind') IS NOT 'task')
      ORDER BY seq LIMIT ?`).all(root,root,after,limit);
    const task = this.#db.prepare<[string], { id: string; parent: string; original: string; bot: string | null }>(
      'SELECT session_id AS id,parent,original,bot FROM chat_tasks WHERE session_id=?');
    const owners = new Map<string, AgentEvent['task']>();
    return this.#load(rows).map(event => {
      if (event.sessionId === root) return event;
      if (!owners.has(event.sessionId)) owners.set(event.sessionId,task.get(event.sessionId));
      const owner = owners.get(event.sessionId);
      return owner ? { ...event, sessionId: root, task: owner } : event;
    });
  }

  readAll(after: number, limit: number): AgentEvent[] {
    return this.#load(
      this.#db.prepare<[number, number], Row>('SELECT seq, session_id, body, created_at FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit),
    );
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
        WHERE session_id IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?)
          AND seq > 0 ORDER BY seq DESC LIMIT ?`)
      .all(sessionId, sessionId, limit);
    return this.#load(rows.reverse());
  }

  #load(rows: Row[]): AgentEvent[] {
    const stored = rows.map(toEvent);
    const clean = this.#secrets.redactStoredEvents(stored);
    const events = isDeepStrictEqual(clean, stored) ? stored : clean.map(withoutThinking);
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
      .prepare<[number], { session_id: string }>(`SELECT session_id FROM events WHERE kind = 'session_created' AND COALESCE(json_extract(body, '$.origin.kind'), 'chat') NOT IN ('room', 'subagent', 'task') ORDER BY seq DESC LIMIT ?`)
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
    return this.#db.prepare('SELECT 1 FROM events WHERE session_id = ? AND seq > 0 LIMIT 1').get(sessionId) !== undefined;
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
