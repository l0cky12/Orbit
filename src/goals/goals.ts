import { randomUUID } from 'node:crypto';
import { ASK_QUESTION, cardEntries } from '../cards/question/card.js';
import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { EventLog } from '../events.js';
import { HttpError } from '../http.js';
import type { Routines } from '../routines/routines.js';
import type { Secrets } from '../secrets.js';
import type { Goal, GoalActivity, GoalDetail, GoalDraft, GoalSource } from './model.js';

type Deps = { db: Db; engine: Engine; log: EventLog; routines: Routines; secrets: Secrets; owner: string };
type Check = { sessionId: string; turnId: string; at: string; status: string; reply: string | null };
type Draft = { id: string; sessionId: string; callId: string; at: string; state: string };
type Page = { id: string; version: number; title: string; at: string; stale: number };
type Handoff = { id: string; sessionId: string; at: string; title: string };
type Teammate = Handoff & { sender: string; sentTurn: string; turnId: string | null };
type Scope = { full: string; linked: string; closed: string | null };

const linkedCalls = `SELECT made.session_id, json_extract(made.body, '$.callId') FROM json_each(@linked) AS handoff
  JOIN events made ON made.session_id = json_extract(handoff.value, '$.sessionId') AND made.kind = 'tool_call'
    AND json_extract(made.body, '$.turnId') = json_extract(handoff.value, '$.turnId')`;
const sourceCall = (session: string, call: string) =>
  `(${session} IN (SELECT value FROM json_each(@full)) OR (${session}, ${call}) IN (${linkedCalls}))`;
const checkReply = (seqRange: string) => `(SELECT json_extract(part.value, '$.text')
  FROM events said, json_each(said.body, '$.content') part
  WHERE said.session_id = ended.session_id AND said.kind = 'assistant_message' AND ${seqRange}
    AND json_extract(said.body, '$.turnId') = json_extract(ended.body, '$.turnId')
    AND json_extract(part.value, '$.type') = 'text' AND trim(json_extract(part.value, '$.text')) != ''
  ORDER BY said.seq DESC, part.key LIMIT 1)`;
type Approval = { sessionId: string; id: string; at: string; lastTurn: number };
const SUGGESTIONS = {
  approval: { action: 'Review the tool approval', reason: 'This work is waiting for your permission to continue.' },
  draft: { action: 'Review the message draft', reason: 'A Bot prepared a draft that is waiting for your review.' },
  question: { action: 'Answer the Bot’s question', reason: 'A Bot asked for input and is waiting for your answer.' },
};
type Row = Omit<Goal, 'source'> & { kind: GoalSource['kind']; sourceId: string };
const COLUMNS = 'id, owner, kind, source_id AS sourceId, outcome, next_step AS nextStep, trigger, closed_at AS closedAt';
const MAX_ENTRIES = 20;
const concise = (text: string) => [...(text.trim().split('\n')[0] ?? '')].slice(0, 200).join('');
const toGoal = ({ kind, sourceId, ...rest }: Row): Goal => ({ ...rest, source: { kind, id: sourceId } });
const checked = (status: string) => status === 'completed' ? 'Check completed' : status === 'cancelled' ? 'Check stopped' : 'Check failed';

export class Goals {
  constructor(private readonly deps: Deps) {
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('chat', 'routine')),
        source_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        next_step TEXT NOT NULL,
        trigger TEXT NOT NULL,
        closed_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS goals_open_source ON goals(owner, kind, source_id) WHERE closed_at IS NULL;
    `);
  }

  list(): Goal[] {
    const { db, owner } = this.deps;
    return db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM goals WHERE owner = ? ORDER BY closed_at IS NOT NULL, rowid DESC`)
      .all(owner).map((row) => this.#clean(toGoal(row)));
  }

  create({ source, ...given }: GoalDraft): Goal {
    const { db, owner } = this.deps;
    if (!this.#source(source)) throw new HttpError(404, 'The goal source is unavailable on this Skydocked profile.');
    const { outcome, nextStep, trigger } = this.#clean(given);
    return db.transaction(() => {
      const id = randomUUID();
      db.prepare(`INSERT INTO goals (id, owner, kind, source_id, outcome, next_step, trigger)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner, kind, source_id) WHERE closed_at IS NULL DO NOTHING`)
        .run(id, owner, source.kind, source.id, outcome, nextStep, trigger);
      const row = db.prepare<[string, string, string], Row>(`SELECT ${COLUMNS} FROM goals WHERE owner = ? AND kind = ? AND source_id = ? AND closed_at IS NULL`)
        .get(owner, source.kind, source.id);
      if (!row) throw new Error('Could not read the tracked goal.');
      return this.#clean(toGoal(row));
    }).immediate();
  }

  close(id: string, pauseSchedule: boolean): Goal {
    const { db, owner, routines } = this.deps;
    return db.transaction(() => {
      const goal = this.#get(id);
      if (goal.closedAt) return goal;
      if (pauseSchedule && goal.source.kind === 'routine') routines.update(goal.source.id, { paused: true });
      db.prepare('UPDATE goals SET closed_at = ? WHERE id = ? AND owner = ?').run(new Date().toISOString(), id, owner);
      return this.#get(id);
    }).immediate();
  }

  detail(id: string): GoalDetail {
    const goal = this.#get(id);
    const closed = goal.closedAt;
    const source = this.#source(goal.source);
    const { db, routines } = this.deps;
    const schedule = goal.source.kind === 'routine' ? routines.get(goal.source.id) : null;
    const roots = goal.source.kind === 'chat' ? [goal.source.id] : db.prepare<[string, string | null, string | null], { sessionId: string }>(
      'SELECT session_id AS sessionId FROM routine_runs WHERE routine_id = ? AND (? IS NULL OR started_at <= ?)',
    ).all(goal.source.id, closed, closed).map(({ sessionId }) => sessionId);
    const sessions = JSON.stringify(roots);
    const workers = db.prepare<{ sessions: string; closed: string | null }, Handoff>(`
      SELECT id, session_id AS sessionId, finished_at AS at, title FROM subagents
      WHERE parent_session IN (SELECT value FROM json_each(@sessions))
        AND finished_at IS NOT NULL AND (@closed IS NULL OR finished_at <= @closed)`).all({ sessions, closed });
    const teammates = db.prepare<{ sessions: string; closed: string | null }, Teammate>(`
      SELECT delivered.id, delivered.session_id AS sessionId, delivered.created_at AS at,
        COALESCE(agent.name, json_extract(sent.body, '$.input.to')) AS title, sent.session_id AS sender,
        json_extract(sent.body, '$.turnId') AS sentTurn,
        CASE WHEN delivered.wakes = 1 AND delivered.turn_id = delivered.id THEN delivered.turn_id END AS turnId
      FROM events sent
      JOIN agent_inbox delivered ON delivered.dedupe_key = 'teammate:' || sent.session_id || ':' || json_extract(sent.body, '$.callId')
      LEFT JOIN agents agent ON agent.session_id = delivered.session_id
      WHERE sent.session_id IN (SELECT value FROM json_each(@sessions)) AND sent.kind = 'tool_call'
        AND json_extract(sent.body, '$.tool') = 'send_to_agent' AND sent.seq > 0
        AND (@closed IS NULL OR delivered.created_at <= @closed)`).all({ sessions, closed });
    const linked = teammates.filter(({ turnId }) => turnId !== null);
    const wholeSessions = [...new Set([...roots, ...workers.map(({ sessionId }) => sessionId)])];
    const related = [...new Set([...wholeSessions, ...linked.map(({ sessionId }) => sessionId)])];
    const available = new Set(db.prepare<[string], { id: string }>(`
      SELECT session_id AS id FROM events WHERE session_id IN (SELECT value FROM json_each(?))
        AND kind = 'session_created' AND seq > 0`).all(JSON.stringify(related)).map(({ id }) => id));
    const full = new Set(wholeSessions.filter((sessionId) => available.has(sessionId)));
    const delivered = linked.filter(({ sessionId }) => available.has(sessionId));
    const scope = { full: JSON.stringify([...full]), linked: JSON.stringify(delivered.map(({ sessionId, turnId }) => ({ sessionId, turnId }))), closed };
    const { activity, pending } = this.#cards(scope, full, delivered);
    const pages = db.prepare<Scope, Page>(`
      SELECT p.page_id AS id, p.version, p.title, p.created_at AS at,
        EXISTS(SELECT 1 FROM page_revisions newer WHERE newer.page_id = p.page_id AND newer.version > p.version) AS stale
      FROM page_revisions p WHERE ${sourceCall('p.session_id', 'p.call_id')} AND (@closed IS NULL OR p.created_at <= @closed)
      ORDER BY p.created_at DESC, p.rowid DESC LIMIT ${MAX_ENTRIES}`).all(scope);
    const evidence: GoalActivity[] = pages.map(({ id: pageId, version, title, at, stale }) => ({
      id: `page:${pageId}:${version}`, kind: 'evidence', at, title: `${title} · version ${version}`,
      reference: { kind: 'page', id: pageId, version, stale: !!stale },
    }));
    const { checks, lastReport } = this.#checks(sessions, goal.source.kind, closed);
    const entries = [...checks, ...evidence, ...activity];
    for (const { id: workerId, sessionId, at, title } of workers) {
      if (!available.has(sessionId)) continue;
      entries.push({ id: `worker:${workerId}`, kind: 'handoff', at, title, reference: { kind: 'session', sessionId, turnId: null } });
    }
    for (const teammate of teammates) {
      const received = teammate.turnId !== null && available.has(teammate.sessionId);
      entries.push({ id: `teammate:${teammate.id}`, kind: 'handoff', at: teammate.at, title: `Handoff to ${teammate.title}`,
        reference: { kind: 'session', sessionId: received ? teammate.sessionId : teammate.sender, turnId: received ? teammate.turnId : teammate.sentTurn } });
    }
    const timeline = entries.sort(newest).slice(0, MAX_ENTRIES);
    const latestEvidence = evidence[0] ?? null;
    const lastChange = lastReport && (!latestEvidence || lastReport.at >= latestEvidence.at) ? lastReport : latestEvidence;
    const decision = pending.sort(newest)[0];
    const kind = decision?.reference.kind;
    const suggestion = decision && kind && kind !== 'page' && kind !== 'session' ? { ...SUGGESTIONS[kind], source: decision } : null;
    return this.#clean({
      goal, sourceTitle: source?.title ?? null, unavailableSources: related.length - available.size,
      schedule: schedule && { paused: schedule.paused, nextRunAt: schedule.nextRunAt },
      lastChange, evidence: latestEvidence,
      timeline, pending: closed ? [] : pending,
      suggestion: closed ? null : suggestion,
    });
  }

  #get(id: string): Goal {
    const { db, owner } = this.deps;
    const row = db.prepare<[string, string], Row>(`SELECT ${COLUMNS} FROM goals WHERE id = ? AND owner = ?`).get(id, owner);
    if (!row) throw new HttpError(404, 'This goal is unavailable on this Skydocked profile.');
    return this.#clean(toGoal(row));
  }

  #source({ kind, id }: GoalSource) {
    const { engine, routines } = this.deps;
    return kind === 'routine' ? routines.get(id) : engine.view(id);
  }

  #clean<T>(value: T): T {
    return this.deps.secrets.redactDeep(value);
  }

  #checks(sessions: string, kind: GoalSource['kind'], closed: string | null) {
    const { db } = this.deps;
    // Search the turn window first. Older replies can still match out-of-order events.
    const checks = db.prepare<{ sessions: string; kind: GoalSource['kind']; closed: string | null }, Check>(`
      SELECT ended.session_id AS sessionId, json_extract(ended.body, '$.turnId') AS turnId,
        ended.created_at AS at, json_extract(ended.body, '$.status') AS status,
        COALESCE(
          ${checkReply('said.seq > started.seq AND said.seq < ended.seq')},
          CASE WHEN (ended.session_id, json_extract(ended.body, '$.turnId')) IN (
            SELECT session_id, json_extract(body, '$.turnId') FROM events
            WHERE session_id IN (SELECT value FROM json_each(@sessions)) AND kind = 'assistant_message'
          ) THEN ${checkReply('said.seq < min(started.seq, ended.seq)')} END
        ) AS reply
      FROM events ended
      JOIN events started ON started.session_id = ended.session_id AND started.kind = 'turn_started'
        AND json_extract(started.body, '$.turnId') = json_extract(ended.body, '$.turnId')
      WHERE ended.session_id IN (SELECT value FROM json_each(@sessions)) AND ended.kind = 'turn_ended' AND ended.seq > 0
        AND json_extract(started.body, '$.from') IS NULL AND json_extract(started.body, '$.card') IS NULL
        AND (@closed IS NULL OR ended.created_at <= @closed)
        AND (@kind = 'chat' OR EXISTS (
          SELECT 1 FROM routine_runs run WHERE run.id = json_extract(ended.body, '$.turnId') AND run.session_id = ended.session_id
        ))
      ORDER BY ended.seq DESC`).iterate({ sessions, kind, closed });
    const entries: GoalActivity[] = [];
    const seen = new Set<string>();
    let lastReport: GoalActivity | null = null;
    let latestText = '';
    let foundPreviousReport = false;
    for (const { sessionId, turnId, at, status, reply } of checks) {
      const id = `check:${sessionId}:${turnId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const text = this.#clean(reply ?? '').trim();
      const entry: GoalActivity = { id, kind: 'check', title: concise(text) || checked(status), at, reference: { kind: 'session', sessionId, turnId } };
      if (entries.length < MAX_ENTRIES) entries.push(entry);
      if (status === 'completed' && text && !foundPreviousReport) {
        if (lastReport && latestText !== text) foundPreviousReport = true;
        else {
          latestText = text;
          lastReport = entry;
        }
      }
      if (entries.length === MAX_ENTRIES && foundPreviousReport) break;
    }
    return { checks: entries, lastReport };
  }

  #cards(scope: Scope, full: Set<string>, delivered: Teammate[]) {
    const { db, log, engine } = this.deps;
    const pending: GoalActivity[] = [];
    const activity: GoalActivity[] = [];
    const drafts = db.prepare<Scope, Draft>(`
      SELECT id, session_id AS sessionId, call_id AS callId, created_at AS at, state FROM draft_cards
      WHERE ${sourceCall('session_id', 'call_id')} AND (@closed IS NULL OR created_at <= @closed)`).all(scope);
    for (const { id, sessionId, callId, at, state } of drafts) {
      const card: GoalActivity = { id: `draft:${id}`, kind: 'decision', at, title: 'Message draft', reference: { kind: 'draft', source: { sessionId, callId, draftId: id } } };
      activity.push(card);
      if (state === 'pending' || state === 'failed') pending.push(card);
    }
    const questionsIn = db.prepare<Scope & { ask: string }, { sessionId: string }>(`
      SELECT DISTINCT session_id AS sessionId FROM events
      WHERE ${sourceCall('session_id', "json_extract(body, '$.callId')")} AND kind = 'tool_call' AND seq > 0
        AND json_extract(body, '$.tool') = @ask AND (@closed IS NULL OR created_at <= @closed)`).all({ ...scope, ask: ASK_QUESTION });
    for (const { sessionId } of questionsIn) {
      const events = log.readForQuestionCards(sessionId);
      for (const { card: { callId, turnId, state, questions }, opened: { at } } of cardEntries(events)) {
        if (!full.has(sessionId) && !delivered.some((item) => item.sessionId === sessionId && item.turnId === turnId)) continue;
        if (scope.closed && at > scope.closed) continue;
        const card: GoalActivity = {
          id: `question:${sessionId}:${callId}`, kind: 'decision', at, title: concise(questions[0]?.prompt ?? 'Question'),
          reference: { kind: 'question', source: { sessionId, callId } },
        };
        activity.push(card);
        if (state === 'pending') pending.push(card);
      }
    }
    const approvals = db.prepare<Scope, Approval>(`
      SELECT waiting.session_id AS sessionId, json_extract(waiting.body, '$.callId') AS id,
        waiting.created_at AS at,
        waiting.seq > COALESCE((SELECT MAX(ended.seq) FROM events ended
          WHERE ended.session_id = waiting.session_id AND ended.kind = 'turn_ended'), 0) AS lastTurn
      FROM events waiting WHERE ${sourceCall('waiting.session_id', "json_extract(waiting.body, '$.callId')")}
        AND waiting.kind = 'waiting_approval' AND waiting.seq > 0
        AND (@closed IS NULL OR waiting.created_at <= @closed)`).all(scope);
    const open = new Map<string, Set<string>>();
    for (const { sessionId, id, at, lastTurn } of approvals) {
      const card: GoalActivity = { id: `approval:${sessionId}:${id}`, kind: 'decision', at, title: 'Tool approval', reference: { kind: 'approval', source: { sessionId, callId: id } } };
      activity.push(card);
      if (!lastTurn) continue;
      if (!open.has(sessionId)) open.set(sessionId, new Set(engine.view(sessionId)?.approvals.map(({ callId }) => callId)));
      if (open.get(sessionId)?.has(id)) pending.push(card);
    }
    return { activity, pending };
  }
}

function newest(a: GoalActivity, b: GoalActivity): number {
  return b.at.localeCompare(a.at);
}
