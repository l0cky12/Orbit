import { Cron } from 'croner';
import type { Schedule } from '../api/schema';
import { localZone, scheduleText } from '../lib/when';
import type { Written } from './schedule-draft';

const RUNS = 5;
/** agentd refuses an interval outside these limits. */
const SHORTEST_SECONDS = 60;
const LONGEST_SECONDS = 31_536_000;

export type Preview = { readonly schedule: Schedule; readonly summary: string; readonly runs: readonly Date[] } | { readonly problem: string };

function summaryOf(schedule: Schedule): string {
  const text = scheduleText(schedule);
  if (text.startsWith('Every ')) return `Runs e${text.slice(1)}`;
  if (/^Week(day|end)s /.test(text)) return `Runs on w${text.slice(1)}`;
  return /^[A-Z]/.test(text) ? `Runs on ${text}` : `Runs on the cron schedule ${text}`;
}

function knowsZone(timeZone: string): boolean {
  try {
    return Boolean(Intl.DateTimeFormat('en-US', { timeZone }));
  } catch {
    return false;
  }
}

/** `planned` is the next run that agentd already has. An interval counts on from it. */
function intervalRuns(everySeconds: number, now: Date, planned: Date | null): Date[] {
  const every = everySeconds * 1_000;
  const first = planned && planned > now ? planned.getTime() : now.getTime() + every;
  return Array.from({ length: RUNS }, (_, index) => new Date(first + index * every));
}

/** agentd plans cron schedules with the same version of croner, so both agree on the days when the clocks change. */
export function previewOf(written: Written, now: Date, planned: Date | null = null): Preview {
  if ('problem' in written) return written;
  const { schedule } = written;
  if (schedule.kind === 'interval') {
    const { everySeconds } = schedule;
    if (everySeconds < SHORTEST_SECONDS) return { problem: 'The shortest interval is 1 minute.' };
    if (everySeconds > LONGEST_SECONDS) return { problem: 'The longest interval is 365 days.' };
    return { schedule, summary: summaryOf(schedule), runs: intervalRuns(everySeconds, now, planned) };
  }
  const { expression, timezone = localZone() } = schedule;
  if (!knowsZone(timezone)) return { problem: `This phone doesn't know the time zone ${timezone}.` };
  const check = Cron.validate(expression, { timezone });
  if (!check.valid) return { problem: `This cron schedule doesn't work. ${check.message.replace(/^\w+: /, '')}` };
  const runs = new Cron(expression, { paused: true, timezone }).nextRuns(RUNS, now);
  return runs.length ? { schedule, summary: summaryOf(schedule), runs } : { problem: 'This schedule never runs.' };
}
