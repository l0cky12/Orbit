import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { TurnStatus } from '../events.js';
import { errorMessage, type Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { firstRun, slotsAt, type Schedule } from './schedule.js';

export type RoutineDraft = { title: string; prompt: string; schedule: Schedule };
export type RoutineChange = { [K in keyof RoutineDraft]?: RoutineDraft[K] | undefined } & { paused?: boolean | undefined };
export type Routine = RoutineDraft & { id: string; paused: boolean; nextRunAt: string | null; createdAt: string; updatedAt: string };

export type RunOutcome = 'running' | 'waiting_approval' | 'completed' | 'stopped' | 'failed';
type RunStart = { id: string; routineId: string; trigger: 'schedule' | 'manual'; scheduledFor: string | null; startedAt: string; sessionId: string };
export type RoutineRun = RunStart & { outcome: RunOutcome; reason: string };

type RoutineRow = Omit<Routine, 'schedule' | 'paused'> & { schedule: string; paused: number };
type RunRow = RunStart & { status: TurnStatus | null; reason: string | null };

const ROUTINE_COLUMNS = 'id, title, prompt, schedule, paused, next_run_at AS nextRunAt, created_at AS createdAt, updated_at AS updatedAt';
const RUN_ROWS = `
  SELECT run.id, run.routine_id AS routineId, run.trigger, run.scheduled_for AS scheduledFor, run.started_at AS startedAt, run.session_id AS sessionId,
    json_extract(ended.body, '$.status') AS status, json_extract(ended.body, '$.reason') AS reason
  FROM routine_runs AS run
  LEFT JOIN events AS ended ON ended.session_id = run.session_id AND ended.kind = 'turn_ended' AND json_extract(ended.body, '$.turnId') = run.id
  WHERE run.routine_id = ?`;
const ENDED = { completed: 'completed', failed: 'failed', cancelled: 'stopped' } satisfies Record<TurnStatus, RunOutcome>;

const toRoutine = (row: RoutineRow): Routine => ({ ...row, schedule: JSON.parse(row.schedule) as Schedule, paused: row.paused === 1 });
const toRow = (routine: Routine): RoutineRow => ({ ...routine, schedule: JSON.stringify(routine.schedule), paused: routine.paused ? 1 : 0 });

export class Routines {
  readonly #db: Db;
  readonly #engine: Engine;
  readonly #secrets: Secrets;
  readonly #logger: Logger;

  constructor(deps: { db: Db; engine: Engine; secrets: Secrets; logger: Logger }) {
    this.#db = deps.db;
    this.#engine = deps.engine;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
  }

  create({ title, prompt, schedule }: RoutineDraft, now = new Date()): Routine {
    const createdAt = now.toISOString();
    const nextRunAt = firstRun(schedule, this.#secrets, now);
    const created = this.#secrets.redactDeep({ id: randomUUID(), title, prompt, schedule, paused: false, nextRunAt, createdAt, updatedAt: createdAt });
    this.#db
      .prepare(
        `INSERT INTO routines (id, title, prompt, schedule, paused, next_run_at, created_at, updated_at)
         VALUES (@id, @title, @prompt, @schedule, @paused, @nextRunAt, @createdAt, @updatedAt)`,
      )
      .run(toRow(created));
    return created;
  }

  list(): Routine[] {
    const rows = this.#db.prepare<[], RoutineRow>(`SELECT ${ROUTINE_COLUMNS} FROM routines ORDER BY created_at, id`).all();
    return this.#secrets.redactDeep(rows.map(toRoutine));
  }

  get(id: string): Routine | null {
    const row = this.#db.prepare<[string], RoutineRow>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE id = ?`).get(id);
    return row ? this.#secrets.redactDeep(toRoutine(row)) : null;
  }

  update(id: string, change: RoutineChange, now = new Date()): Routine | null {
    const before = this.get(id);
    if (!before) return null;
    const { title = before.title, prompt = before.prompt, schedule = before.schedule, paused = before.paused } = change;
    const replan = (before.paused && !paused) || !isDeepStrictEqual(schedule, before.schedule);
    const planned = replan ? firstRun(schedule, this.#secrets, now) : before.nextRunAt;
    const after = this.#secrets.redactDeep({ ...before, title, prompt, schedule, paused, nextRunAt: paused ? null : planned, updatedAt: now.toISOString() });
    this.#db
      .prepare(
        `UPDATE routines SET title = @title, prompt = @prompt, schedule = @schedule, paused = @paused, next_run_at = @nextRunAt, updated_at = @updatedAt
         WHERE id = @id`,
      )
      .run(toRow(after));
    return after;
  }

  async remove(id: string): Promise<boolean> {
    const active = this.#activeRun(id);
    const stopped = active && this.#engine.stopTurn(active.sessionId, active.id);
    const found = this.#db.transaction(() => {
      this.#db.prepare('DELETE FROM routine_runs WHERE routine_id = ?').run(id);
      return this.#db.prepare('DELETE FROM routines WHERE id = ?').run(id).changes > 0;
    })();
    await stopped;
    return found;
  }

  runs(id: string): RoutineRun[] {
    const rows = this.#db.prepare<[string], RunRow>(`${RUN_ROWS} ORDER BY run.started_at DESC, run.rowid DESC LIMIT 100`).all(id);
    return this.#secrets.redactDeep(rows.map((row) => this.#toRun(row)));
  }

  runNow(id: string, now = new Date()): RoutineRun | 'unknown' | 'active' {
    const routine = this.get(id);
    if (!routine) return 'unknown';
    if (this.#activeRun(id)) return 'active';
    const run = this.#db.transaction(() => this.#start(routine, { trigger: 'manual', scheduledFor: null }, now)).immediate();
    return { ...run, outcome: 'running', reason: '' };
  }

  tick(now = new Date()): void {
    const due = this.#db.prepare<[string], RoutineRow & { nextRunAt: string }>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE next_run_at <= ?`).all(now.toISOString());
    for (const row of due) {
      try {
        this.#db.transaction(() => this.#fire(toRoutine(row), row.nextRunAt, now)).immediate();
      } catch (error) {
        this.#logger.error('routine could not start; it is tried again on the next tick', { routineId: row.id, error: errorMessage(error) });
      }
    }
  }

  #fire(routine: Routine, nextRunAt: string, now: Date): void {
    const { due, next } = slotsAt(routine.schedule, nextRunAt, now);
    if (this.#activeRun(routine.id)) this.#logger.info('routine skipped a slot, because its last run is still active', { routineId: routine.id, scheduledFor: due });
    else this.#start(routine, { trigger: 'schedule', scheduledFor: due }, now);
    this.#db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(next, routine.id);
  }

  /** The run id is also the turn id, so a run's outcome is read from the turn it started and survives a crash with it. */
  #start({ id: routineId, title, prompt }: Routine, start: Pick<RunStart, 'trigger' | 'scheduledFor'>, now: Date): RunStart {
    const startedAt = now.toISOString();
    const sessionId = this.#engine.createSession(`Routine: ${title}`, { kind: 'cron', jobId: routineId, scheduledFor: start.scheduledFor ?? startedAt });
    const run: RunStart = { id: randomUUID(), routineId, ...start, startedAt, sessionId };
    this.#db
      .prepare('INSERT INTO routine_runs (id, routine_id, trigger, scheduled_for, started_at, session_id) VALUES (@id, @routineId, @trigger, @scheduledFor, @startedAt, @sessionId)')
      .run(run);
    this.#engine.post(sessionId, prompt, run.id);
    return run;
  }

  #activeRun(id: string): RunRow | undefined {
    return this.#db.prepare<[string], RunRow>(`${RUN_ROWS} AND ended.seq IS NULL`).get(id);
  }

  #toRun({ status, reason, ...run }: RunRow): RoutineRun {
    if (status) return { ...run, outcome: ENDED[status], reason: reason ?? '' };
    const waiting = this.#engine.view(run.sessionId)?.status === 'waiting_approval';
    return { ...run, outcome: waiting ? 'waiting_approval' : 'running', reason: '' };
  }
}
