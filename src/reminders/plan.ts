import { z } from 'zod';
import { nextAfter } from '../cron.js';
import { HttpError } from '../http.js';
import { isQuiet, QuietHours } from '../notifications/registration.js';
import { localSlot, midnight, Timezone } from '../routines/suggestion-recipes.js';
import { Link } from './sources.js';

const Timestamp = z.int().positive().max(253402300799999);
const Days = z.array(z.int().min(0).max(6)).min(1).max(7);
const Text = z.string().trim().min(1).max(2000);
const Source = z.union([
  z.strictObject({ message: z.int().positive() }),
  z.strictObject({ meeting: z.uuid(), quote: Text }),
]);
export const Plan = z.strictObject({
  source: Source,
  kind: z.enum(['remind', 'reply', 'goal', 'prepare', 'task']),
  label: z.string().trim().max(2000),
  owner: z.string().trim().min(1).max(100),
  timezone: Timezone,
  at: Timestamp,
  taskMinute: z.int().min(0).max(1439).optional(),
  lead: z.int().min(0).max(10080).default(0),
  link: Link.optional(),
  date: z.string().max(64).nullable().optional(),
  onlyChanges: z.boolean().default(false),
  quiet: QuietHours.optional(),
  repeat: Days.optional(),
}).superRefine((plan, ctx) => {
  const service = plan.kind === 'task' ? 'tasks' : plan.kind === 'prepare' ? 'calendar' : null;
  if ((!plan.label && plan.kind !== 'prepare') || (plan.kind === 'prepare' ? !plan.lead : plan.lead !== 0)
    || (!plan.link && plan.date !== undefined) || (plan.link && plan.link.service !== service) || (plan.kind === 'task' && !plan.link)
    || (plan.taskMinute !== undefined && plan.kind !== 'task')
    || (plan.onlyChanges && !plan.link) || (plan.repeat && plan.kind !== 'remind')) {
    ctx.addIssue({ code: 'custom', message: 'Choose a compatible reminder and source.' });
  }
});
export type Plan = z.infer<typeof Plan>;
export type Notice = 'due' | 'changed' | 'unavailable';
export type State = {
  plan: Plan;
  due: number | null;
  snooze?: number;
  checked?: number;
  previousDate?: string | null;
  notice?: Notice;
  closed?: 'done' | 'stopped';
  proof?: string;
  next: number | null;
  suggestedDays?: number[];
};

export const MINUTE = 60_000;

// Google Tasks stores a calendar day, regardless of the offset in its timestamp.
function onDay(date: string, plan: Plan) {
  const day = Date.parse(date) / 86400000;
  // Older task plans carried the time of day in an absolute timestamp.
  const minute = plan.taskMinute ?? localSlot(plan.at, plan.timezone).minute;
  const start = midnight(day, plan.timezone);
  const at = start + minute * MINUTE;
  const actual = localSlot(at, plan.timezone);
  if (actual.day === day && actual.minute === minute) return at;
  // Use the first valid minute after a clock jump, and fire only once on a repeated hour.
  const corrected = at + (minute - actual.minute + (day - actual.day) * 1440) * MINUTE;
  const check = localSlot(corrected, plan.timezone);
  if (check.day === day && check.minute === minute) return corrected;
  // The two offsets straddle a missing wall time. Find the jump itself, including a gap at midnight.
  let left = Math.max(start, Math.min(corrected, at)) / MINUTE;
  let right = Math.max(corrected, at) / MINUTE;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    const slot = localSlot(middle * MINUTE, plan.timezone);
    if (slot.day < day || (slot.day === day && slot.minute < minute)) left = middle + 1;
    else right = middle;
  }
  return left * MINUTE;
}

export function dueTime(plan: Plan) {
  if (plan.kind === 'task') return plan.date ? onDay(plan.date, plan) : null;
  return (plan.link && plan.date ? Date.parse(plan.date) : plan.at) - plan.lead * MINUTE;
}

export function finishedEvent(state: State, now: number) {
  return state.plan.kind === 'prepare' && state.due !== null && now >= state.due + state.plan.lead * MINUTE;
}

export function reevaluate(state: State, now: number) {
  const { plan, due, snooze } = state;
  if (state.closed || finishedEvent(state, now)) {
    state.closed ??= 'stopped';
    delete state.notice;
    state.next = null;
    return;
  }
  const check = plan.link ? (state.checked ?? now) + 6 * 3600000 : Infinity;
  const target = snooze ?? (plan.onlyChanges ? null : due);
  if (snooze && snooze > now) delete state.notice;
  else if (state.notice !== 'unavailable') {
    if (state.previousDate !== undefined) state.notice = 'changed';
    else if (target !== null && target <= now) state.notice = 'due';
  }
  let next = Math.min(check, state.notice ? Infinity : target ?? Infinity);
  if (state.notice && plan.quiet && isQuiet(plan.quiet, new Date(now))) {
    delete state.notice;
    const [hour, minute] = plan.quiet.end.split(':');
    const end = nextAfter({ expression: `${minute} ${hour} * * *`, timezone: plan.quiet.timezone }, new Date(now));
    next = Math.min(next, end ? Date.parse(end) : now + MINUTE);
  }
  if (plan.kind === 'prepare' && due !== null) next = Math.min(next, due + plan.lead * MINUTE);
  state.next = Number.isFinite(next) ? next : null;
}

export function complete(state: State, now: number) {
  const { plan } = state;
  delete state.notice;
  delete state.snooze;
  if (plan.repeat) {
    const { minute } = localSlot(plan.at, plan.timezone);
    const expression = `${minute % 60} ${Math.floor(minute / 60)} * * ${plan.repeat.join(',')}`;
    const next = nextAfter({ expression, timezone: plan.timezone }, new Date(Math.max(now, plan.at)));
    if (!next) throw new HttpError(409, 'Choose another schedule.');
    state.next = state.due = plan.at = Date.parse(next);
  } else {
    state.closed = 'done';
    state.next = null;
  }
}
