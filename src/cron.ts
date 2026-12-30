import { randomUUID } from 'node:crypto';
import { Cron } from 'croner';
import type { Db } from './db.js';
import type { Logger } from './logger.js';
import { describeError } from './log-fields.js';
import type { Secrets } from './secrets.js';

export type CronPattern = { expression: string; timezone: string };
export type CronJob = CronPattern & { id: string; prompt: string; nextRunAt: string | null; createdAt: string };
export type CronRun = { jobId: string; scheduledFor: string; firedAt: string; sessionId: string };

const JOB_COLUMNS = 'id, expression, timezone, prompt, next_run_at AS nextRunAt, created_at AS createdAt';
const pattern = (cron: CronPattern) => new Cron(cron.expression, { paused: true, timezone: cron.timezone });
export const nextAfter = (cron: CronPattern, now: Date) => pattern(cron).nextRun(now)?.toISOString() ?? null;

export function latestDue(cron: CronPattern, now: Date): string | null {
  const nextWholeSecond = new Date(Math.floor(now.getTime() / 1000) * 1000 + 1000);
  return pattern(cron).previousRuns(1, nextWholeSecond)[0]?.toISOString() ?? null;
}

export class InvalidSchedule extends Error {
  constructor(problem: string) {
    super(`invalid schedule: ${problem}`);
  }
}

export function firstRun({ expression, timezone }: CronPattern, secrets: Secrets, now: Date): string {
  if ([expression, timezone].some((text) => secrets.redact(text) !== text)) throw new InvalidSchedule('it contains a secret');
  const check = Cron.validate(expression, { timezone });
  if (!check.valid) throw new InvalidSchedule(check.message);
  const first = nextAfter({ expression, timezone }, now);
  if (first === null) throw new InvalidSchedule('it never runs');
  return first;
}

export class CronScheduler {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  readonly #wake: (job: CronJob, scheduledFor: string) => string;

  constructor(deps: { db: Db; secrets: Secrets; logger: Logger; wake: (job: CronJob, scheduledFor: string) => string }) {
    this.#db = deps.db;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
    this.#wake = deps.wake;
  }

  add(job: CronPattern & { prompt: string }, now = new Date()): CronJob {
    const nextRunAt = firstRun(job, this.#secrets, now);
    const created: CronJob = { id: randomUUID(), ...job, prompt: this.#secrets.redact(job.prompt), nextRunAt, createdAt: now.toISOString() };
    this.#db
      .prepare('INSERT INTO cron_jobs (id, expression, timezone, prompt, next_run_at, created_at) VALUES (@id, @expression, @timezone, @prompt, @nextRunAt, @createdAt)')
      .run(created);
    return created;
  }

  list(): CronJob[] {
    return this.#secrets.redactDeep(this.#db.prepare<[], CronJob>(`SELECT ${JOB_COLUMNS} FROM cron_jobs ORDER BY created_at, id`).all());
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM cron_jobs WHERE id = ?').run(id).changes > 0;
  }

  runs(jobId: string): CronRun[] {
    return this.#db
      .prepare<[string], CronRun>(
        'SELECT job_id AS jobId, scheduled_for AS scheduledFor, fired_at AS firedAt, session_id AS sessionId FROM cron_runs WHERE job_id = ? ORDER BY scheduled_for DESC LIMIT 100',
      )
      .all(jobId);
  }

  tick(now = new Date()): void {
    const due = this.#db.prepare<[string], CronJob>(`SELECT ${JOB_COLUMNS} FROM cron_jobs WHERE next_run_at <= ?`).all(now.toISOString());
    for (const job of due) {
      try {
        this.#db.transaction(() => this.#fire(job, now)).immediate();
      } catch (error) {
        this.#logger.error('cron job could not start; it is tried again on the next tick', { jobId: job.id, ...describeError(error) });
      }
    }
  }

  #fire(job: CronJob, now: Date): void {
    const scheduledFor = latestDue(job, now) ?? job.nextRunAt;
    if (scheduledFor === null) return;
    if (!this.#db.prepare('SELECT 1 FROM cron_runs WHERE job_id = ? AND scheduled_for = ?').get(job.id, scheduledFor)) {
      const sessionId = this.#wake(job, scheduledFor);
      this.#db.prepare('INSERT INTO cron_runs (job_id, scheduled_for, fired_at, session_id) VALUES (?, ?, ?, ?)').run(job.id, scheduledFor, now.toISOString(), sessionId);
    }
    this.#db.prepare('UPDATE cron_jobs SET next_run_at = ? WHERE id = ?').run(nextAfter(job, now), job.id);
  }
}
