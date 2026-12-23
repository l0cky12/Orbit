import { firstRun as firstCronRun, latestDue, nextAfter, type CronPattern } from '../cron.js';
import type { Secrets } from '../secrets.js';

export type Schedule = ({ kind: 'cron' } & CronPattern) | { kind: 'interval'; everySeconds: number };
export type Slots = { due: string; next: string | null };

const later = (from: number, seconds: number) => new Date(from + seconds * 1000).toISOString();

export function firstRun(schedule: Schedule, secrets: Secrets, now: Date): string {
  return schedule.kind === 'cron' ? firstCronRun(schedule, secrets, now) : later(now.getTime(), schedule.everySeconds);
}

/** Slots missed while the daemon was down collapse into the latest one. */
export function slotsAt(schedule: Schedule, nextRunAt: string, now: Date): Slots {
  if (schedule.kind === 'cron') return { due: latestDue(schedule, now) ?? nextRunAt, next: nextAfter(schedule, now) };
  const planned = Date.parse(nextRunAt);
  const missed = Math.floor((now.getTime() - planned) / (schedule.everySeconds * 1000));
  return { due: later(planned, missed * schedule.everySeconds), next: later(planned, (missed + 1) * schedule.everySeconds) };
}
