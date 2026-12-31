import { z } from 'zod';
import type { GoogleApps } from '../google/apps.js';
import { asked } from '../google/tools.js';
import { readToolName } from '../routines/suggestion-recipes.js';
import type { ToolRegistry } from '../tools.js';
import { codeIn } from './commands.js';

/** People join a few minutes early. */
const SOON_MS = 10 * 60_000;
const ANSWERS_WITHIN_MS = 10_000;
const MAX_GUESTS = 30;

const When = z.object({ dateTime: z.iso.datetime({ offset: true }).optional() }).optional();
const Events = z.object({
  items: z.array(z.object({
    status: z.string().optional(), summary: z.string().optional(), hangoutLink: z.string().optional(), start: When, end: When,
    attendees: z.array(z.object({ self: z.boolean().optional(), resource: z.boolean().optional(), responseStatus: z.string().optional(), displayName: z.string().optional() })).optional(),
  })).default([]),
});

export type CalendarCall = { code: string; title: string | null; guests: string[] };
type Apps = Pick<GoogleApps, 'connected' | 'connection' | 'watchedRequestsFor'>;

/** The Google Meet calls that the connected calendars have now or in the next minutes. Null when no calendar can be read. */
export async function callsNow(google: Apps, tools: Pick<ToolRegistry, 'ruleFor' | 'permissions'>, now = Date.now()): Promise<CalendarCall[] | null> {
  const isAllowed = () => tools.permissions?.groups['mcp__orbit-calendar:reads'] !== 'deny' && tools.ruleFor(readToolName('calendar')) !== 'deny';
  if (!isAllowed()) return null;
  const accounts = google.connected('calendar').flatMap((email) => google.connection('calendar', email) ?? []);
  if (!accounts.length) return null;
  const found = await Promise.allSettled(accounts.map(async ({ id }) => {
    const { google: send } = google.watchedRequestsFor('calendar', id, AbortSignal.timeout(ANSWERS_WITHIN_MS), isAllowed);
    return asked(Events, send({ api: 'calendar', path: '/calendars/primary/events', query: {
      timeMin: new Date(now).toISOString(), timeMax: new Date(now + SOON_MS).toISOString(), singleEvents: true, maxResults: 50,
      fields: 'items(status,summary,hangoutLink,start(dateTime),end(dateTime),attendees(self,resource,responseStatus,displayName))',
    } }));
  }));
  const answers = found.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  if (!answers.length) return null;
  const calls = new Map<string, CalendarCall>();
  for (const event of answers.flatMap(({ items }) => items)) {
    const code = event.hangoutLink && codeIn(event.hangoutLink);
    const { dateTime: start } = event.start ?? {};
    const { dateTime: end } = event.end ?? {};
    // An event that lasts all day has a date and no time.
    if (!code || !start || !end || Date.parse(start) > now + SOON_MS || Date.parse(end) <= now) continue;
    if (event.status === 'cancelled' || event.attendees?.some(({ self, responseStatus }) => self && responseStatus === 'declined')) continue;
    const guests = (event.attendees ?? []).filter(({ self, resource, responseStatus }) => !self && !resource && responseStatus !== 'declined');
    calls.set(code, { code, title: event.summary?.trim().slice(0, 120) || null, guests: guests.flatMap(({ displayName }) => displayName?.trim() || []).slice(0, MAX_GUESTS) });
  }
  return [...calls.values()];
}
