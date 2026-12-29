import { hash } from 'node:crypto';
import { z } from 'zod';

export const ReadService = z.enum(['tasks', 'calendar']);
export type ReadService = z.infer<typeof ReadService>;

export const readToolName = (service: ReadService) => service === 'tasks' ? 'mcp__orbit-tasks__list_tasks' : 'mcp__orbit-calendar__list_events';

const DAY = 86_400_000;
const MINUTE = 60_000;

export const Timezone = z.string().min(1).max(100).transform((name, ctx) => {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Choose a valid time zone.' });
    return z.NEVER;
  }
}).refine((name) => !/^[+-]/.test(name), 'Choose a named time zone.');

export const digest = (...values: string[]) => hash('sha256', JSON.stringify(values));

type Slot = { day: number; minute: number };
export function localSlot(at: number, timezone: string): Slot {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  const { year = 0, month = 0, day = 0, hour = 0, minute = 0 } = parts;
  return { day: Date.UTC(year, month - 1, day) / DAY, minute: hour * 60 + minute };
}

export function midnight(day: number, timezone: string): number {
  let left = day * 1440 - 1440;
  let right = day * 1440 + 1440;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (localSlot(middle * MINUTE, timezone).day < day) left = middle + 1;
    else right = middle;
  }
  return left * MINUTE;
}

const weekday = (day: number) => new Date(day * DAY).getUTCDay();
const workday = (day: number) => weekday(day) !== 0 && weekday(day) !== 6;
const previousWorkday = (day: number) => day - (weekday(day) === 1 ? 3 : 1);
const WINDOW = 90;

export function repeatCron(today: Slot, minutes: (day: number, earliest: number, latest: number) => number[], observedOnly = false): string | null {
  const { day, minute } = today;
  const recent = new Map<number, number[]>();
  const times = (date: number) => {
    const found = recent.get(date) ?? minutes(date, minute - WINDOW, minute + WINDOW);
    recent.set(date, found);
    return found;
  };
  const matches = (first: number, second: number) => {
    const earlier = times(first);
    const later = times(second);
    return earlier.some((a) => later.some((b) => Math.max(a, b, minute) - Math.min(a, b, minute) <= WINDOW));
  };
  const time = `${minute % 60} ${Math.floor(minute / 60)} * *`;
  if (!observedOnly && workday(day) && matches(previousWorkday(day), previousWorkday(previousWorkday(day)))) return `${time} 1-5`;
  if (!observedOnly && matches(day - 1, day - 2)) return `${time} *`;
  if (matches(day - 7, day - 14)) return `${time} ${weekday(day)}`;
  // For a different workweek, propose only the three observed days.
  for (let second = day - 1; second > day - 6; second--) {
    if (!times(second).length) continue;
    for (let first = second - 1; first >= day - 6; first--) {
      if (matches(first, second)) return `${time} ${[first, second, day].map(weekday).sort().join(',')}`;
    }
  }
  return null;
}

const REQUEST = /^(?:(?:can|could|would) you )?(?:please )?(?:(?:show|list|review|summari[sz]e)(?: me)?|check|give me) (?:a (?:list|summary) of )?/;
const TASKS = /^(?:what(?: are|'re) )?(?:my |the )?(?:open |incomplete |outstanding |pending )?(?:google )?tasks(?: (?:on|in|from) (?:my |the )?(?:google )?task list)?$/;
const OPEN_TASKS = /^(?:which|what) (?:of my )?(?:google )?tasks are (?:still )?(?:open|incomplete|outstanding|pending)(?: today)?$/;
const AGENDA = /^(?:my |the )?today's (?:(?:google )?calendar(?: agenda)?|agenda|schedule|events)$/;
const TODAY = /^(?:what(?: is|'s) (?:on|in) )?(?:my |the )?(?:(?:google )?calendar(?: agenda)?|agenda|schedule|(?:calendar )?events)(?: for)? today$/;
const MY_DAY = /^what do i have (?:on (?:my |the )?calendar )?today$/;

export function askedFor(text: string, service: ReadService): boolean {
  if (text.length > 160 || /[\r\n]/.test(text)) return false;
  const clean = text.trim().toLowerCase().replaceAll('’', "'").replace(/[.?!]$/, '').replace(REQUEST, '');
  if (service === 'tasks') return TASKS.test(clean) || OPEN_TASKS.test(clean);
  return AGENDA.test(clean) || TODAY.test(clean) || MY_DAY.test(clean);
}

const Email = z.email().max(320);
const ListSource = z.string().regex(/^(?:[\w-]{1,200}={0,2}|@default)$/);
const CalendarSource = z.string().min(1).max(300).regex(/^[\w.@%+#=:-]+$/).refine((id) => id !== '.' && id !== '..');
const Limit = z.int().min(1).max(50).default(10);
const TasksInput = z.strictObject({ account: Email, listId: ListSource.default('@default'), includeCompleted: z.literal(false).default(false), limit: Limit });
const CalendarInput = z.strictObject({ account: Email, calendarId: CalendarSource.default('primary'), from: z.iso.datetime({ offset: true }), until: z.iso.datetime({ offset: true }), limit: Limit });

export type ReadSource = { service: ReadService; email: string; source: string; limit: number };
export type ReadRequest = ReadSource & { range?: { from: number; until: number } };
export function readRequest(name: string, input: unknown): ReadRequest | null {
  if (name === readToolName('tasks')) {
    const args = TasksInput.safeParse(input).data;
    return args ? { service: 'tasks', email: args.account, source: args.listId, limit: args.limit } : null;
  }
  if (name !== readToolName('calendar')) return null;
  const args = CalendarInput.safeParse(input).data;
  return args ? { service: 'calendar', email: args.account, source: args.calendarId, limit: args.limit, range: { from: Date.parse(args.from), until: Date.parse(args.until) } } : null;
}

export function isToday({ from, until }: NonNullable<ReadRequest['range']>, day: number, timezone: string): boolean {
  const end = midnight(day + 1, timezone);
  return from === midnight(day, timezone) && (until === end || until === end - 1000 || until === end - 1);
}

export function readInput({ service, email, source, limit }: ReadSource, timezone: string, now: number) {
  if (service === 'tasks') return { account: email, listId: source, includeCompleted: false, limit };
  const { day } = localSlot(now, timezone);
  return { account: email, calendarId: source, from: new Date(midnight(day, timezone)).toISOString(), until: new Date(midnight(day + 1, timezone)).toISOString(), limit };
}

export function readDraft({ service, email, source }: ReadSource, kind: 'starter' | 'repeat', timezone: string) {
  const label = `for ${email} using ${readToolName(service)}`;
  if (service === 'tasks') return {
    title: kind === 'starter' ? 'Friday task review' : 'Open task check-in',
    prompt: `Summarize the open Google Tasks in list ${JSON.stringify(source)} ${label}. Highlight overdue tasks and tasks due soon. Leave all tasks unchanged.`,
  };
  return {
    title: kind === 'starter' ? 'Weekday agenda' : 'Calendar check-in',
    prompt: `Summarize today's Google Calendar agenda in ${timezone} from calendar ${JSON.stringify(source)} ${label}. Include start times and all-day events. Leave all events unchanged.`,
  };
}
