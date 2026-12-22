import { randomUUID } from 'node:crypto';
import { Cron } from 'croner';
import type { Db } from './db.js';
import { errorMessage, type Logger } from './logger.js';
import type { Secrets } from './secrets.js';

export type CronJob = { id: string; expression: string; timezone: string; prompt: string; nextRunAt: string | null; createdAt: string };
export type CronRun = { jobId: string; scheduledFor: string; firedAt: string; sessionId: string };

const JOB_COLUMNS = 'id, expression, timezone, prompt, next_run_at AS nextRunAt, created_at AS createdAt';
const pattern = (job: { expression: string; timezone: string }) => new Cron(job.expression, { paused: true, timezone: job.timezone });
const nextAfter = (job: { expression: string; timezone: string }, now: Date) => pattern(job).nextRun(now)?.toISOString() ?? null;

function latestDue(job: CronJob, now: Date): string | null {
  const nextWholeSecond = new Date(Math.floor(now.getTime() / 1000) * 1000 + 1000);
  return pattern(job).previousRuns(1, nextWholeSecond)[0]?.toISOString() ?? job.nextRunAt;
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

  add(job: { expression: string; timezone: string; prompt: string }, now = new Date()): CronJob {
    if ([job.expression, job.timezone].some((text) => this.#secrets.redact(text) !== text)) throw new Error('invalid schedule: it contains a secret');
    const check = Cron.validate(job.expression, { timezone: job.timezone });
    if (!check.valid) throw new Error(`invalid schedule: ${check.message}`);
    const created: CronJob = { id: randomUUID(), ...job, prompt: this.#secrets.redact(job.prompt), nextRunAt: nextAfter(job, now), createdAt: now.toISOString() };
    if (created.nextRunAt === null) throw new Error('invalid schedule: it never runs');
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
        this.#logger.error('cron job could not start; it is tried again on the next tick', { jobId: job.id, error: errorMessage(error) });
      }
    }
  }

  #fire(job: CronJob, now: Date): void {
    const scheduledFor = latestDue(job, now);
    if (scheduledFor === null) return;
    const sessionId = this.#wake(job, scheduledFor);
    this.#db.prepare('INSERT INTO cron_runs (job_id, scheduled_for, fired_at, session_id) VALUES (?, ?, ?, ?)').run(job.id, scheduledFor, now.toISOString(), sessionId);
    this.#db.prepare('UPDATE cron_jobs SET next_run_at = ? WHERE id = ?').run(nextAfter(job, now), job.id);
  }
}
