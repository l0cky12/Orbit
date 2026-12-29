import type { Routine, SavedSchedule } from '../api/schema';

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const UNITS = [['day', 86_400], ['hour', 3_600], ['minute', 60], ['second', 1]] as const;

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const clockText = (hour: number, minute: number) => `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;

function daysText(field: string): string | null {
  if (field === '*') return 'Every day';
  if (field === '1-5') return 'Weekdays';
  if (field === '0,6') return 'Weekends';
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  const names = field.split(',').map((day) => `${DAYS[Number(day) % 7]}s`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join();
}

function cronText(expression: string): string {
  const [, minute, hour, field] = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(expression) ?? [];
  const days = field ? daysText(field) : null;
  if (!minute || !hour || !days) return expression;
  return `${days} at ${clockText(Number(hour), Number(minute))}`;
}

const EVENT_TEXT: Partial<Record<string, string>> = { webhook: 'On a webhook', github: 'On GitHub events', gmail: 'On new mail' };

export function scheduleText(schedule: SavedSchedule, zone = localZone()): string {
  if (schedule.kind === 'event') return EVENT_TEXT[schedule.source.kind] ?? 'On an event';
  if (schedule.kind === 'interval') {
    const [unit, size] = UNITS.find(([, seconds]) => schedule.everySeconds % seconds === 0) ?? UNITS[3];
    const count = schedule.everySeconds / size;
    return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
  }
  const text = cronText(schedule.expression);
  return schedule.timezone && schedule.timezone !== zone ? `${text} (${schedule.timezone})` : text;
}

/** "in 5 min", "3 h ago", and a date for anything more than a week away. */
export function relativeTime(at: number, now = Date.now()): string {
  const seconds = Math.round(Math.abs(at - now) / 1_000);
  if (seconds < 45) return at > now ? 'in a moment' : 'just now';
  const [count, unit] = seconds < 3_570 ? [Math.round(seconds / 60), 'min'] : seconds < 84_600 ? [Math.round(seconds / 3_600), 'h'] : [Math.round(seconds / 86_400), 'd'];
  if (unit === 'd' && count > 7) return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return at > now ? `in ${count} ${unit}` : `${count} ${unit} ago`;
}

export function durationText(ms: number): string {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1_000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function nextRunText({ schedule, paused, nextRunAt }: Pick<Routine, 'schedule' | 'paused' | 'nextRunAt'>): string {
  if (paused) return 'Paused';
  if (schedule.kind === 'event') return 'Waiting for the next event';
  return nextRunAt ? `Next run ${relativeTime(Date.parse(nextRunAt))}` : 'No next run';
}

export function routineControls(routine: Routine, inHome: boolean) {
  if (inHome && routine.schedule.kind === 'event') {
    return { canToggle: false, status: 'Paused. Event triggers stay on the original computer. You can still use Run now.' };
  }
  return { canToggle: true, status: nextRunText(routine) };
}
