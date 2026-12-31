import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { Engine, PendingApproval } from '../engine.js';
import type { AgentEvent, EventLog, TurnStatus } from '../events.js';
import type { Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import type { PendingCard, PendingCards } from '../pending-cards.js';
import type { Secrets } from '../secrets.js';
import { fold } from '../session.js';
import { SPAWN_BUDGET, type Inbox } from './inbox.js';
import { Refused } from './schema.js';
import { textOf, type Turns } from './turns.js';

const MAX_RUNNING = 5;
const ENDED_LISTED = 20;
const ACTIVITY_CHARS = 200;
const ENDED = { completed: 'completed', failed: 'failed', cancelled: 'stopped' } as const satisfies Record<TurnStatus, string>;

type Status = 'running' | (typeof ENDED)[TurnStatus];
type Row = {
  id: string;
  parentSession: string;
  sessionId: string;
  title: string;
  chainId: string;
  status: Status;
  stopping: 'parent' | 'user' | 'forgotten' | null;
  result: string;
  createdAt: string;
  finishedAt: string | null;
};
export type SubagentView = Pick<Row, 'id' | 'title' | 'status' | 'sessionId' | 'result' | 'createdAt' | 'finishedAt'> & { activity: string; approvals: PendingApproval[]; cards: PendingCard[] };

const COLUMNS = `id, parent_session AS parentSession, session_id AS sessionId, title, chain_id AS chainId, status, stopping, result, created_at AS createdAt, finished_at AS finishedAt`;

export const WORKER_CONTEXT =
  'You are a background worker that another conversation of the same Bot started. Nobody reads your messages while you work, so do not ask questions. Do the task, then end with a complete answer, because only your last message goes back.';

type Deps = { cards: PendingCards; db: Db; log: EventLog; engine: Engine; secrets: Secrets; logger: Logger; inbox: Inbox; turns: Turns };

export class Subagents {
  readonly #deps: Deps;

  constructor(deps: Deps) {
    this.#deps = deps;
  }

  isWorker(sessionId: string): boolean {
    return this.#deps.db.prepare('SELECT 1 FROM subagents WHERE session_id = ?').get(sessionId) !== undefined;
  }

  isRunningFor(parentSession: string): boolean {
    return this.#deps.db.prepare(`SELECT 1 FROM subagents WHERE parent_session = ? AND status = 'running'`).get(parentSession) !== undefined;
  }

  spawn({ parentSession, callId, title, task }: { parentSession: string; callId: string; title: string; task: string }): string {
    const { db, engine, inbox, log, secrets } = this.#deps;
    return log.transaction(() => {
      const earlier = db.prepare<[string, string], { id: string }>('SELECT id FROM subagents WHERE parent_session = ? AND call_id = ?').get(parentSession, callId);
      if (earlier) return earlier.id;
      if (this.isWorker(parentSession)) throw new Refused('conflict', 'a background worker cannot start another one. Do the task yourself.');
      const root = db.prepare<[string],string>('SELECT parent FROM chat_tasks WHERE session_id=?').pluck().get(parentSession) ?? parentSession;
      const running = db.prepare<[string,string], { count: number }>(`SELECT COUNT(*) AS count FROM subagents
        WHERE parent_session IN (SELECT ? UNION ALL SELECT session_id FROM chat_tasks WHERE parent=?) AND status = 'running'`).get(root,root);
      if ((running?.count ?? 0) >= MAX_RUNNING) throw new Refused('conflict', `${MAX_RUNNING} background workers already run for this conversation. Wait for one, or stop one.`);
      const parent = fold(log.read(parentSession));
      const chainId = inbox.chainOf(parent.turn?.turnId ?? parentSession);
      if (!inbox.spend(chainId, 'spawns')) throw new Refused('conflict', `${SPAWN_BUDGET} background workers started since the user last wrote. Tell the user what you have, and wait for them.`);
      const selection = parent.turn?.selection ?? parent.selection ?? undefined;
      const id = randomUUID();
      const sessionId = engine.createSession(`Worker: ${title}`, { kind: 'subagent', parentSessionId: parentSession }, selection);
      db.prepare('INSERT INTO subagents (id, parent_session, call_id, session_id, title, chain_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        id, parentSession, callId, sessionId, secrets.redact(title), chainId, new Date().toISOString(),
      );
      engine.post(sessionId, task, id, selection, parent.persona ?? undefined);
      return id;
    });
  }

  /** Reaches a running worker before its next model call. If its turn ends first, the message starts another turn. */
  steer({ id, parentSession, callId, text }: { id: string; parentSession: string; callId: string; text: string }): void {
    const { inbox, log } = this.#deps;
    log.transaction(() => {
      const dedupeKey = `steer:${parentSession}:${callId}`;
      if (inbox.has(dedupeKey)) return;
      const worker = this.#owned(id, parentSession);
      if (worker.status !== 'running' || worker.stopping !== null) throw new Refused('conflict', `this worker is not running any more (${worker.status}). Start a new one.`);
      inbox.put({ dedupeKey, sessionId: worker.sessionId, kind: 'steer', text, wakes: true, chainId: worker.chainId });
    });
  }

  async stop(id: string, by: 'parent' | 'user', parentSession?: string): Promise<SubagentView> {
    const { db, engine, inbox, log } = this.#deps;
    const worker = parentSession === undefined ? this.#get(id) : this.#owned(id, parentSession);
    if (worker.status === 'running') {
      log.transaction(() => {
        db.prepare('UPDATE subagents SET stopping = ? WHERE id = ? AND stopping IS NULL').run(by, id);
        inbox.drop(worker.sessionId);
      });
      await engine.stopTurn(worker.sessionId);
      this.settle();
    }
    return this.view(id);
  }

  view(id: string, parentSession?: string): SubagentView {
    return this.#toView(parentSession === undefined ? this.#get(id) : this.#owned(id, parentSession));
  }

  /** Every worker that runs or waits for an answer, and then the newest that ended. */
  list(parentSessions: string[]): SubagentView[] {
    const tasks = this.#deps.db.prepare<[string], string>('SELECT session_id FROM chat_tasks WHERE parent IN (SELECT value FROM json_each(?))')
      .pluck().all(JSON.stringify(parentSessions));
    const cards = this.#deps.cards();
    const rows = (which: string, limit: number) =>
      this.#deps.db
        .prepare<{ parents: string; asking: string; limit: number }, Row>(`SELECT ${COLUMNS} FROM subagents WHERE parent_session IN (SELECT value FROM json_each(@parents)) AND ${which} ORDER BY rowid DESC LIMIT @limit`)
        .all({ parents: JSON.stringify([...parentSessions, ...tasks]), asking: JSON.stringify([...cards.sessions]), limit });
    const open = `(status = 'running' OR session_id IN (SELECT value FROM json_each(@asking)))`;
    return [...rows(open, -1), ...rows(`NOT ${open}`, ENDED_LISTED)].map((row) => this.#toView(row, cards));
  }

  /** The answer to its question starts another turn, and the parent hears how that one ends. */
  resume(sessionId: string): void {
    this.#deps.db
      .prepare(`UPDATE subagents SET status = 'running', stopping = NULL, result = '', finished_at = NULL WHERE session_id = ? AND status != 'running' AND stopping IS NOT 'forgotten'`)
      .run(sessionId);
  }

  /** Marks every running worker of a conversation, and `settle` stops them. A forgotten parent hears nothing, also when somebody answers a worker that ended. */
  halt(parentSession: string, by: 'parent' | 'forgotten'): void {
    const { db, inbox } = this.#deps;
    const halted = db
      .prepare<[string, string, string], { sessionId: string }>(`UPDATE subagents SET stopping = ? WHERE parent_session = ? AND (status = 'running' OR ? = 'forgotten') RETURNING session_id AS sessionId`)
      .all(by, parentSession, by);
    for (const { sessionId } of halted) inbox.drop(sessionId);
  }

  settle(): void {
    const { db, engine, inbox, log, logger, turns } = this.#deps;
    for (const worker of db.prepare<[], Row>(`SELECT ${COLUMNS} FROM subagents WHERE status = 'running'`).all()) {
      if (worker.stopping !== null && turns.isRunning(worker.sessionId)) {
        engine.stopTurn(worker.sessionId).catch((error: unknown) => logger.error('a background worker could not be stopped', { subagentId: worker.id, ...describeError(error) }));
        continue;
      }
      log.transaction(() => {
        if (inbox.isWaiting(worker.sessionId)) return;
        const outcome = turns.lastOutcome(worker.sessionId);
        if (!outcome) return;
        const status = ENDED[outcome.status];
        const result = [outcome.reply, outcome.status === 'completed' ? '' : outcome.reason].filter(Boolean).join('\n\n');
        db.prepare('UPDATE subagents SET status = ?, result = ?, finished_at = ? WHERE id = ?').run(status, result, new Date().toISOString(), worker.id);
        if (worker.stopping === 'forgotten') return;
        inbox.put({
          dedupeKey: `subagent:${worker.id}:${outcome.turnId}`,
          sessionId: worker.parentSession,
          kind: 'subagent',
          source: { kind: 'subagent', id: worker.id, title: worker.title, status },
          text: `The background worker "${worker.title}" (${worker.id}) ${status}.${result ? `\n\n${result}` : ''}`,
          wakes: worker.stopping !== 'parent',
          chainId: worker.chainId,
        });
      });
    }
  }

  #get(id: string): Row {
    const row = this.#deps.db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM subagents WHERE id = ?`).get(id);
    if (!row) throw new Refused('missing', `there is no background worker ${JSON.stringify(id)}`);
    return row;
  }

  #owned(id: string, parentSession: string): Row {
    const row = this.#get(id);
    if (row.parentSession !== parentSession) throw new Refused('missing', `there is no background worker ${JSON.stringify(id)} in this conversation`);
    return row;
  }

  #toView({ id, title, status, stopping, sessionId, result, createdAt, finishedAt }: Row, cards = this.#deps.cards()): SubagentView {
    const { engine, log, secrets } = this.#deps;
    const running = status === 'running';
    // The view reads the whole log on a first turn. Reuse that read for the activity line in this call only.
    let whole: AgentEvent[] | undefined;
    const approvals = running ? (engine.view(sessionId, (events) => (whole = events))?.approvals ?? []) : [];
    const last = running ? (whole ?? log.read(sessionId)).findLast((event) => event.kind === 'tool_call' || textOf(event) !== '') : undefined;
    const activity = last?.kind === 'tool_call' ? `Using ${last.tool}` : last ? (textOf(last).split('\n')[0] ?? '').slice(0, ACTIVITY_CHARS) : '';
    return { id, title: secrets.redact(title), status, sessionId, result: secrets.redact(result), createdAt, finishedAt, activity, approvals, cards: stopping === 'forgotten' ? [] : cards.of(sessionId) };
  }
}
