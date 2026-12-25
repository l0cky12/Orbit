import type { Schedule } from '../api/schema';
import { clockText, DAYS, localZone } from '../lib/when';

export type Repeat = 'daily' | 'weekdays' | 'days' | 'interval' | 'advanced';
export const UNIT_SECONDS = { minute: 60, hour: 3_600 } as const;
export type Unit = keyof typeof UNIT_SECONDS;

/** What the builder holds. A field that the chosen repeat does not use keeps its value for when it is chosen again. */
export type ScheduleDraft = {
  readonly repeat: Repeat;
  /** As typed, such as "9:00 AM" or "14:30". */
  readonly time: string;
  /** 0 is Sunday. */
  readonly days: readonly number[];
  readonly count: string;
  readonly unit: Unit;
  /** What Advanced saves. It can start as an interval, and typing a cron schedule replaces that. */
  readonly advanced: Schedule;
};

export type Written = { readonly schedule: Schedule } | { readonly problem: string };

const DAY_NAMES = DAYS.map((day) => day.slice(0, 3).toLowerCase());
const DAILY_CRON = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/;

const cron = (expression: string, timezone = localZone()): Schedule => ({ kind: 'cron', expression, timezone });
export const newSchedule = () => cron('0 9 * * 1-5');

function timeOf(text: string): { hour: number; minute: number } | null {
  const [, hours, minutes, half] = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text.trim().toLowerCase()) ?? [];
  if (!hours || (!minutes && !half)) return null;
  const typed = Number(hours);
  const minute = Number(minutes ?? 0);
  if (minute > 59 || typed > 23 || (half && (typed < 1 || typed > 12))) return null;
  return { hour: half ? (typed % 12) + (half === 'pm' ? 12 : 0) : typed, minute };
}

/** The days of a cron field such as "1,3-5", where 7 is also Sunday. */
function daysIn(field: string): number[] {
  const days = field.split(',').flatMap((part) => {
    const [first = 0, last = first] = part.split('-').map(Number);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => (first + index) % 7);
  });
  return [...new Set(days)].sort();
}

export function scheduleDraftOf(schedule: Schedule): ScheduleDraft {
  const advanced: ScheduleDraft = { repeat: 'advanced', time: '9:00 AM', days: [1], count: '2', unit: 'hour', advanced: schedule };
  if (schedule.kind === 'interval') {
    const { everySeconds } = schedule;
    if (everySeconds % UNIT_SECONDS.minute) return advanced;
    const unit = everySeconds % UNIT_SECONDS.hour ? 'minute' : 'hour';
    return { ...advanced, repeat: 'interval', unit, count: String(everySeconds / UNIT_SECONDS[unit]) };
  }
  const { expression, timezone = localZone() } = schedule;
  const numbered = expression.replace(/[a-z]{3}/gi, (name) => String(DAY_NAMES.indexOf(name.toLowerCase())));
  const [, minute, hour, field] = DAILY_CRON.exec(numbered) ?? [];
  if (!minute || !hour || !field || Number(minute) > 59 || Number(hour) > 23 || timezone !== localZone()) return advanced;
  const time = clockText(Number(hour), Number(minute));
  if (field === '*') return { ...advanced, repeat: 'daily', time };
  if (field === '1-5') return { ...advanced, repeat: 'weekdays', time };
  const days = daysIn(field);
  return days.length ? { ...advanced, repeat: 'days', time, days } : advanced;
}

function writeAdvanced(schedule: Schedule): Written {
  if (schedule.kind === 'interval') return { schedule };
  const expression = schedule.expression.trim();
  return expression ? { schedule: cron(expression, schedule.timezone) } : { problem: 'Write a cron schedule.' };
}

export function writeSchedule({ repeat, time, days, count, unit, advanced }: ScheduleDraft): Written {
  if (repeat === 'advanced') return writeAdvanced(advanced);
  if (repeat === 'interval') {
    if (!/^0*[1-9]\d*$/.test(count)) return { problem: `Choose a whole number of ${unit}s, 1 or more.` };
    return { schedule: { kind: 'interval', everySeconds: Number(count) * UNIT_SECONDS[unit] } };
  }
  const at = timeOf(time);
  if (!at) return { problem: 'Write a time, such as 9:00 AM or 14:30.' };
  if (repeat === 'days' && !days.length) return { problem: 'Choose at least one day.' };
  const field = { daily: '*', weekdays: '1-5', days: [...days].sort().join(',') }[repeat];
  return { schedule: cron(`${at.minute} ${at.hour} * * ${field}`) };
}

/** Advanced starts with the schedule that was chosen, but keeps one that no other choice can show. */
export function chooseRepeat(draft: ScheduleDraft, repeat: Repeat): ScheduleDraft {
  const keepsAdvanced = 'schedule' in writeAdvanced(draft.advanced) && scheduleDraftOf(draft.advanced).repeat === 'advanced';
  const written = writeSchedule(draft);
  const replaces = repeat === 'advanced' && !keepsAdvanced && 'schedule' in written;
  return { ...draft, repeat, ...(replaces && { advanced: written.schedule }) };
}

/** Typing in Advanced replaces an interval, and keeps the time zone of a cron schedule. */
export const typeCron = (draft: ScheduleDraft, expression: string): ScheduleDraft => ({
  ...draft,
  advanced: cron(expression, draft.advanced.kind === 'cron' ? draft.advanced.timezone : undefined),
});
