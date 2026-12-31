import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { SessionOrigin, TurnStatus } from '../events.js';
import { HttpError } from '../http.js';
import type { Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import type { Secrets } from '../secrets.js';
import { forgetCursor, startCursor } from '../triggers/cursors.js';
import { fencedPrompt, type EventSchedule, type TriggerEvent } from '../triggers/event.js';
import { routineHealth, type RoutineHealth } from './health.js';
import { firstRun, slotsAt, type Schedule, type TimedSchedule } from './schedule.js';
import type { RoutineSuggestions } from './suggestions.js';

type RoutineDraft = { title: string; prompt: string; schedule: Schedule };
type RoutineChange = { [K in keyof RoutineDraft]?: RoutineDraft[K] | undefined } & { paused?: boolean | undefined; changeAlerts?: boolean | undefined };
export type Routine = RoutineDraft & { health?: RoutineHealth; id: string; botId?: string; restrictedRead?: true; paused: boolean; changeAlerts: boolean; comparisonValue: string | null; nextRunAt: string | null; createdAt: string; updatedAt: string };
export type EventRoutine = Routine & { schedule: EventSchedule };

export type RunOutcome = 'running' | 'waiting_approval' | 'completed' | 'stopped' | 'failed';
type RunStart = { id: string; routineId: string; trigger: 'schedule' | 'manual' | 'event'; scheduledFor: string | null; startedAt: string; sessionId: string };
/** `reply` is the first line of the run's last reply, or empty before it replies. */
export type RoutineRun = RunStart & { outcome: RunOutcome; reason: string; reply: string; alertGeneration?: string };

type RoutineRow = Omit<Routine, 'schedule' | 'paused' | 'botId' | 'changeAlerts' | 'restrictedRead'> & { schedule: string; paused: number; changeAlerts: number; botId: string | null; restrictedRead: number };
type RunRow = RunStart & { status: TurnStatus | null; reason: string | null; reply: string | null; alertGeneration: string | null };
type DatabaseVersion = { local: bigint; external: bigint };
type HistoryCache = DatabaseVersion & { histories: Map<string, string>; remaining: number };

const ROUTINE_COLUMNS = `id, title, prompt, schedule, paused, next_run_at AS nextRunAt, created_at AS createdAt, updated_at AS updatedAt,
  (SELECT bot_id FROM routine_owners WHERE routine_id = routines.id) AS botId,
  EXISTS (SELECT 1 FROM routine_read_bindings WHERE routine_id = routines.id) AS restrictedRead,
  EXISTS (SELECT 1 FROM routine_alerts WHERE routine_id = routines.id) AS changeAlerts,
  (SELECT value FROM routine_alerts WHERE routine_id = routines.id) AS comparisonValue`;
const runRows = (reply: string) => `
  SELECT run.id, run.routine_id AS routineId, run.trigger, run.scheduled_for AS scheduledFor, run.started_at AS startedAt, run.session_id AS sessionId,
    json_extract(ended.body, '$.status') AS status, json_extract(ended.body, '$.reason') AS reason, ${reply} AS reply, run.alert_generation AS alertGeneration
  FROM routine_runs AS run
  LEFT JOIN events AS ended ON ended.session_id = run.session_id AND ended.kind = 'turn_ended' AND json_extract(ended.body, '$.turnId') = run.id
  WHERE run.routine_id = ?`;
const LAST_REPLY = `(SELECT json_extract(block.value, '$.text') FROM events AS said, json_each(said.body, '$.content') AS block
  WHERE said.session_id = run.session_id AND said.kind = 'assistant_message' AND json_extract(said.body, '$.turnId') = run.id
    AND json_extract(block.value, '$.type') = 'text' AND trim(json_extract(block.value, '$.text'), char(9, 10, 11, 12, 13, 32)) != ''
  ORDER BY said.seq DESC, block.key LIMIT 1)`;
const RUN_ROWS = runRows('NULL');
const RUN_ROWS_WITH_REPLY = runRows(LAST_REPLY);
const REPLY_LENGTH = 200;
const CACHED_HISTORIES = 128;
const CACHED_HISTORY_LENGTH = 64 * 1024;
const HISTORY_CACHE_BUDGET = 1024 * 1024; // UTF-16 code units across keys and serialized values.
const ENDED = { completed: 'completed', failed: 'failed', cancelled: 'stopped' } satisfies Record<TurnStatus, RunOutcome>;

const toRoutine = ({ botId, restrictedRead, ...row }: RoutineRow): Routine => ({
  ...row, ...(botId && { botId }), ...(restrictedRead && { restrictedRead: true }), schedule: JSON.parse(row.schedule) as Schedule,
  paused: row.paused === 1, changeAlerts: row.changeAlerts === 1,
});
const startsOnEvents = (routine: Routine): routine is EventRoutine => routine.schedule.kind === 'event';
/** What a poller reads. Its saved place stays good while only the topics or the filter change. */
function placeOf(schedule: Schedule): string | null {
  if (schedule.kind !== 'event' || schedule.source.kind === 'webhook') return null;
  return schedule.source.kind === 'github' ? `github:${schedule.source.repository}` : `gmail:${schedule.source.account}`;
}
const toRow = (routine: Routine) => ({ ...routine, schedule: JSON.stringify(routine.schedule), paused: routine.paused ? 1 : 0 });

export class Routines {
  readonly #db: Db;
  readonly #engine: Engine;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  readonly #suggestions: RoutineSuggestions | undefined;
  readonly #removing = new Set<string>();
  readonly #routineById;
  readonly #health;
  readonly #historyVersion;
  readonly #historyRows;
  // Once Secrets replaces its version, the previous cache can be collected.
  readonly #historyCaches = new WeakMap<object, HistoryCache>();

  constructor(deps: { db: Db; engine: Engine; secrets: Secrets; logger: Logger; suggestions?: RoutineSuggestions }) {
    this.#db = deps.db;
    this.#engine = deps.engine;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
    this.#suggestions = deps.suggestions;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS routine_owners (
        routine_id TEXT PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS routine_slots ON routine_runs(routine_id, scheduled_for) WHERE scheduled_for IS NOT NULL;
    `);
    this.#health = routineHealth(this.#db);
    this.#routineById = this.#db.prepare<[string], RoutineRow>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE id = ?`);
    this.#historyVersion = this.#db
      .prepare<[], DatabaseVersion>('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version')
      .safeIntegers();
    this.#historyRows = this.#db.prepare<[string], RunRow>(`${RUN_ROWS_WITH_REPLY} ORDER BY run.rowid DESC LIMIT 100`);
  }

  create({ title, prompt, schedule, botId, paused = false, changeAlerts = false }: RoutineDraft & { paused?: boolean | undefined; botId?: string | undefined; changeAlerts?: boolean | undefined }, now = new Date()): Routine {
    const createdAt = now.toISOString();
    const nextRunAt = firstRun(schedule, this.#secrets, now);
    const created = this.#clean({ id: randomUUID(), ...(botId && { botId }), title, prompt, schedule, paused, changeAlerts, comparisonValue: null, nextRunAt: paused ? null : nextRunAt, createdAt, updatedAt: createdAt });
    this.#db.transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO routines (id, title, prompt, schedule, paused, next_run_at, created_at, updated_at)
           VALUES (@id, @title, @prompt, @schedule, @paused, @nextRunAt, @createdAt, @updatedAt)`,
        )
        .run(toRow(created));
      if (!paused && schedule.kind === 'event') startCursor(this.#db, created.id, schedule.source, createdAt);
      if (botId) this.#db.prepare('INSERT INTO routine_owners (routine_id, bot_id) VALUES (?, ?)').run(created.id, botId);
      if (changeAlerts) this.#db.prepare('INSERT INTO routine_alerts (routine_id) VALUES (?)').run(created.id);
    })();
    return created;
  }

  isRestricted(id: string): boolean {
    return !!this.#db.prepare('SELECT 1 FROM routine_read_bindings WHERE routine_id = ?').get(id);
  }

  list(): Routine[] {
    const rows = this.#db.prepare<[], RoutineRow>(`SELECT ${ROUTINE_COLUMNS} FROM routines ORDER BY created_at, id`).all();
    return rows.map((row) => this.#clean(toRoutine(row)));
  }

  /** Older desktops recorded these owners locally. A stale client cannot reassign a routine. */
  restoreOwners(owners: { routineId: string; botId: string }[]): number {
    const insert = this.#db.prepare('INSERT OR IGNORE INTO routine_owners (routine_id, bot_id) SELECT id, ? FROM routines WHERE id = ?');
    return this.#db.transaction(() => owners.reduce((count, { routineId, botId }) => count + insert.run(botId, routineId).changes, 0))();
  }

  get(id: string): Routine | null {
    if (this.#removing.has(id)) return null;
    const routine = this.#stored(id);
    return routine && this.#clean(routine);
  }

  update(id: string, change: RoutineChange, now = new Date()): Routine | null {
    if (this.#removing.has(id)) return null;
    const before = this.#stored(id);
    if (!before) return null;
    const { title = before.title, prompt = before.prompt, schedule = before.schedule, paused = before.paused, changeAlerts = before.changeAlerts } = change;
    if (before.restrictedRead) {
      if (schedule.kind === 'event') throw new HttpError(409, 'This Google read routine needs a timed schedule.');
      if (change.paused === false) {
        if (!this.#suggestions) throw new HttpError(409, 'This Google read is unavailable.');
        this.#suggestions.bound({ jobId: id });
      }
    }
    const replan = (before.paused && !paused) || !isDeepStrictEqual(schedule, before.schedule);
    const planned = replan ? firstRun(schedule, this.#secrets, now) : before.nextRunAt;
    // An editor uses this timestamp as its version, even if the clock goes backwards.
    const updatedAt = new Date(Math.max(now.getTime(), Date.parse(before.updatedAt) + 1)).toISOString();
    const after = { ...before, title: this.#secrets.redact(title), prompt: this.#secrets.redact(prompt), schedule, paused, changeAlerts, nextRunAt: paused ? null : planned, updatedAt };
    const sourceChanged = placeOf(schedule) !== placeOf(before.schedule);
    const startsAnew = before.paused !== paused || sourceChanged;
    this.#db.transaction(() => {
      this.#db
        .prepare(
          `UPDATE routines SET title = @title, prompt = @prompt, schedule = @schedule, paused = @paused, next_run_at = @nextRunAt, updated_at = @updatedAt
           WHERE id = @id`,
        )
        .run(toRow(after));
      if (startsAnew) {
        forgetCursor(this.#db, id);
        this.#db.prepare(`UPDATE routine_health SET checked_at = CASE WHEN ? THEN NULL ELSE checked_at END,
          failed = 0, incident = NULL, blocked_by = NULL WHERE routine_id = ?`).run(Number(sourceChanged), id);
      }
      if (!paused && schedule.kind === 'event') {
        // Older databases can lack a cursor until the first successful poll. Preserve the pre-edit floor.
        startCursor(this.#db, id, schedule.source, startsAnew ? now.toISOString() : before.updatedAt);
      }
      if (changeAlerts !== before.changeAlerts) {
        if (changeAlerts) this.#db.prepare('INSERT INTO routine_alerts (routine_id) VALUES (?)').run(id);
        else this.#db.prepare('DELETE FROM routine_alerts WHERE routine_id = ?').run(id);
        after.comparisonValue = null;
      }
    })();
    return this.#clean(after);
  }

  // An old review cannot clear later arrivals or undo a newer review.
  reviewSkipped(id: string, through: number): boolean {
    return this.#db.prepare('UPDATE routine_health SET reviewed = max(reviewed, @through) WHERE routine_id = @id AND skipped >= @through').run({ id, through }).changes > 0;
  }

  async remove(id: string): Promise<boolean> {
    this.#removing.add(id);
    try {
      await Promise.all(this.#activeRuns(id).map((run) => this.#engine.stopTurn(run.sessionId, run.id)));
      return this.#db.transaction(() => {
        this.#db.prepare('DELETE FROM routine_runs WHERE routine_id = ?').run(id);
        return this.#db.prepare('DELETE FROM routines WHERE id = ?').run(id).changes > 0;
      })();
    } finally {
      this.#removing.delete(id);
    }
  }

  runs(id: string): RoutineRun[] {
    // A transaction can expose changes that later roll back. Never reuse or store those reads.
    if (this.#db.inTransaction) return this.#readRuns(id);
    const redaction = this.#secrets.redactionVersion;
    const { local, external } = this.#historyVersion.get()!;
    let cache = this.#historyCaches.get(redaction);
    if (cache?.local !== local || cache.external !== external) {
      cache = { local, external, histories: new Map(), remaining: HISTORY_CACHE_BUDGET };
      this.#historyCaches.set(redaction, cache);
    }
    const cached = cache.histories.get(id);
    if (cached !== undefined) return JSON.parse(cached) as RoutineRun[];
    const runs = this.#readRuns(id);
    // Unfinished outcomes depend on the live engine as well as the database.
    if (cache.histories.size < CACHED_HISTORIES && id.length <= CACHED_HISTORY_LENGTH && id.length < cache.remaining && runs.length > 0 &&
      runs.every(({ outcome }) => outcome === 'completed' || outcome === 'stopped' || outcome === 'failed')) {
      const serialized = JSON.stringify(runs);
      // A desktop poll scans in order. Evicting on overflow would miss on every scan.
      const length = id.length + serialized.length;
      if (serialized.length <= CACHED_HISTORY_LENGTH && length <= cache.remaining) {
        cache.histories.set(id, serialized);
        cache.remaining -= length;
      }
    }
    return runs;
  }

  #readRuns(id: string): RoutineRun[] {
    const rows = this.#historyRows.all(id);
    return rows.map((row) => this.#toRun(row));
  }

  run(id: string, runId: string): RoutineRun | null {
    const row = this.#db.prepare<[string, string], RunRow>(`${RUN_ROWS_WITH_REPLY} AND run.id = ?`).get(id, runId);
    return row ? this.#toRun(row) : null;
  }

  /** `event` is what started the run, when that was not the user. The model reads its text after the instructions of the routine. A second call with the same `runId` answers with the first run. */
  runNow(id: string, now = new Date(), event?: { runId: string; text: string; receivedAt: string }): RoutineRun | 'active' | null {
    const routine = this.#stored(id);
    if (!routine || (event && routine.restrictedRead)) return null;
    const known = event && this.run(id, event.runId);
    if (known) return known;
    if (event && routine.paused) return null;
    if (this.isBusy(id)) return 'active';
    const [asked, start] = event
      ? [{ ...routine, prompt: `${routine.prompt}\n\n${event.text}` }, { id: event.runId, trigger: 'event' as const, scheduledFor: null }]
      : [routine, { id: randomUUID(), trigger: 'manual' as const, scheduledFor: null }];
    const origin: SessionOrigin | undefined = event && { kind: 'trigger', jobId: id, source: 'slack', receivedAt: event.receivedAt };
    const run = this.#db.transaction(() => this.#start(asked, start, now, origin)).immediate();
    return { ...run, outcome: 'running', reason: '', reply: '' };
  }

  /** The routine as it is saved, when events start it. Null while it is being deleted. */
  onEvents(id: string): EventRoutine | null {
    const routine = this.#removing.has(id) ? null : this.#stored(id);
    return routine && startsOnEvents(routine) ? routine : null;
  }

  allOnEvents(): EventRoutine[] {
    const rows = this.#db.prepare<[], RoutineRow>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE json_extract(schedule, '$.kind') = 'event'`).all();
    return rows.map(toRoutine).filter(startsOnEvents);
  }

  /** Runs next to earlier runs, because each event is work of its own. The hourly cap of the trigger bounds how many. */
  startOnEvent(routine: EventRoutine, event: TriggerEvent, now: Date): RunStart {
    const origin = { kind: 'trigger' as const, jobId: routine.id, source: event.source, receivedAt: event.receivedAt };
    return this.#start({ ...routine, prompt: fencedPrompt(routine.prompt, event) }, { id: randomUUID(), trigger: 'event', scheduledFor: null }, now, origin);
  }

  tick(now = new Date()): void {
    const due = this.#db.prepare<[string], RoutineRow & { nextRunAt: string }>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE next_run_at <= ?`).all(now.toISOString());
    for (const row of due) {
      try {
        this.#db.transaction(() => this.#fire(toRoutine(row), row.nextRunAt, now)).immediate();
      } catch (error) {
        this.#logger.error('routine could not start; it is tried again on the next tick', { routineId: row.id, ...describeError(error) });
      }
    }
  }

  #fire(routine: Routine, nextRunAt: string, now: Date): void {
    const { due, next } = slotsAt(routine.schedule as TimedSchedule, nextRunAt, now);
    const recorded = this.#db.prepare('SELECT 1 FROM routine_runs WHERE routine_id = ? AND scheduled_for = ?').get(routine.id, due);
    const [active] = this.#activeRuns(routine.id);
    if (active) {
      this.#db.prepare(`INSERT INTO routine_health (routine_id, blocked_by) VALUES (?, ?)
        ON CONFLICT (routine_id) DO UPDATE SET blocked_by = excluded.blocked_by`).run(routine.id, active.sessionId);
      this.#logger.info('routine skipped a slot, because its last run is still active', { routineId: routine.id });
    } else if (!recorded && !this.#removing.has(routine.id)) {
      this.#db.prepare('UPDATE routine_health SET blocked_by = NULL WHERE routine_id = ?').run(routine.id);
      this.#start(routine, { id: randomUUID(), trigger: 'schedule', scheduledFor: due }, now);
    }
    this.#db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(next, routine.id);
  }

  #start({ id: routineId, title, prompt, botId, restrictedRead }: Routine, start: Pick<RunStart, 'id' | 'trigger' | 'scheduledFor'>, now: Date, origin?: Extract<SessionOrigin, { kind: 'trigger' }>): RunStart {
    const startedAt = now.toISOString();
    const cause = origin ?? {
      kind: 'cron' as const, jobId: routineId, scheduledFor: start.scheduledFor ?? startedAt,
      ...(restrictedRead && { restrictedRead }),
    };
    const sessionId = this.#engine.createSession(`Routine: ${title}`, botId ? { ...cause, botId } : cause);
    const run: RunStart = { routineId, ...start, startedAt, sessionId };
    this.#db
      .prepare('INSERT INTO routine_runs (id, routine_id, trigger, scheduled_for, started_at, session_id) VALUES (@id, @routineId, @trigger, @scheduledFor, @startedAt, @sessionId)')
      .run(run);
    this.#engine.post(sessionId, prompt, run.id, undefined, undefined, undefined, undefined, undefined, 'routine');
    this.#logger.info('routine run started', { routineId, sessionId, kind: start.trigger });
    return run;
  }

  #stored(id: string): Routine | null {
    const row = this.#routineById.get(id);
    return row ? toRoutine(row) : null;
  }

  #clean({ title, prompt, schedule, comparisonValue, ...rest }: Routine): Routine {
    const { redact } = this.#secrets;
    const shown = schedule.kind === 'interval' ? schedule : this.#secrets.redactDeep(schedule);
    const value = comparisonValue === null ? [] : [...redact(comparisonValue)];
    const preview = value.length > 240 ? `${value.slice(0, 239).join('')}…` : value.join('');
    const health = this.#health.get(rest.id);
    return { ...rest, ...(health && { health }), title: redact(title), prompt: redact(prompt), schedule: shown, comparisonValue: preview || null };
  }

  isBusy(id: string): boolean {
    return this.#removing.has(id) || this.#activeRuns(id).length > 0;
  }

  #activeRuns(id: string): RunRow[] {
    return this.#db.prepare<[string], RunRow>(`${RUN_ROWS} AND ended.seq IS NULL`).all(id);
  }

  #toRun({ status, reason, reply, alertGeneration, ...row }: RunRow): RoutineRun {
    const line = this.#secrets.redact(reply ?? '').trim().split('\n')[0]?.trim() ?? '';
    const run = { ...row, reply: [...line].slice(0, REPLY_LENGTH).join(''), ...(alertGeneration && { alertGeneration }) };
    if (status) return { ...run, outcome: ENDED[status], reason: this.#secrets.redact(reason ?? '') };
    const waiting = this.#engine.view(run.sessionId)?.status === 'waiting_approval';
    return { ...run, outcome: waiting ? 'waiting_approval' : 'running', reason: '' };
  }
}
