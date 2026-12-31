import { z } from 'zod';
import { digest, localSlot, midnight, Timezone } from '../routines/suggestion-recipes.js';
import type { GoogleApps } from './apps.js';
import { asked, CalendarId, CalendarTime, createEvent, updateEvent, TOOLS, type Google } from './tools.js';

const PREFIX = 'mcp__orbit-calendar__';
export function needsCalendarCheck(name: string, input: unknown) {
  return name === 'create_event' || (name === 'update_event' && !!input && typeof input === 'object' && ('start' in input || 'end' in input));
}
export const calendarWrite = (name: string, input: unknown) => name.startsWith(PREFIX) && needsCalendarCheck(name.slice(PREFIX.length), input);
const Event = z.object({ account: z.string().optional(), calendarId: z.string().default('primary'), attendees: z.array(z.unknown()).default([]) });
/** A new event in the calendar of the user themselves, which nobody else hears about. */
export function isOwnEvent(name: string, input: unknown): boolean {
  const event = name === `${PREFIX}create_event` && Event.safeParse(input).data;
  return !!event && event.attendees.length === 0 && (event.calendarId === 'primary' || event.calendarId.toLowerCase() === event.account?.toLowerCase());
}
/** Google emails the guests at once. */
export const invitesGuests = (name: string, input: unknown): boolean =>
  name.startsWith(PREFIX) && !!z.object({ attendees: z.array(z.unknown()).min(1) }).safeParse(input).success;

const Slot = z.strictObject({ start: CalendarTime, end: CalendarTime });
export const CalendarOptions = z.strictObject({
  calendars: z.array(CalendarId).max(8).default([]),
  slot: Slot.optional(),
});
type Options = z.infer<typeof CalendarOptions>;
type Interval = { start: number; end: number };
const When = z.union([z.object({ dateTime: z.iso.datetime({ offset: true }) }).transform(t => t.dateTime), z.object({ date: z.iso.date() }).transform(t => t.date)]);
const Target = z.object({
  id: z.string(), etag: z.string().min(1), start: When, end: When,
  recurrence: z.array(z.string()).optional(), status: z.string(),
  attendees: z.array(z.object({ email: z.string().min(1) })).default([]), attendeesOmitted: z.boolean().optional(),
});
const Page = z.object({
  timeZone: Timezone,
  nextPageToken: z.string().min(1).optional(),
  items: z.array(z.object({
    id: z.string().min(1), status: z.enum(['confirmed', 'tentative', 'cancelled']),
    start: When.optional(), end: When.optional(), transparency: z.enum(['transparent', 'opaque']).optional(),
    attendees: z.array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() })).optional(),
  })),
});
const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString();
const eventsPath = (id: string) => '/calendars/' + encodeURIComponent(id) + '/events';

function interval(start: string, end: string, zone: string): Interval {
  const instant = (value: string) => {
    if (value.includes('T')) return Date.parse(value);
    const day = Date.parse(value) / DAY;
    const at = midnight(day, zone);
    if (localSlot(at, zone).day !== day) throw new Error('This date does not exist in the calendar time zone.');
    return at;
  };
  const range = { start: instant(start), end: instant(end) };
  if (start.includes('T') !== end.includes('T') || !(range.start < range.end)) throw new Error('Check the start and end times.');
  return range;
}

async function availability(google: Google, id: string, bounds: Interval, exclude?: string) {
  const busy = new Map<string, Interval>();
  const seen = new Set<string>();
  let pageToken: string | undefined;
  let zone: string | undefined;
  // Never treat a truncated or malformed result as an open slot.
  for (let page = 0; page < 20; page++) {
    const result = await asked(Page, google({ api: 'calendar', path: eventsPath(id), query: {
      timeMin: iso(bounds.start), timeMax: iso(bounds.end), pageToken, maxResults: 250, singleEvents: true,
      fields: 'timeZone,nextPageToken,items(id,status,start,end,transparency,attendees(self,responseStatus))',
    } }));
    if (zone && zone !== result.timeZone) throw new Error('Calendar changed during check.');
    zone = result.timeZone;
    for (const e of result.items) {
      if (e.id === exclude || e.status === 'cancelled' || e.transparency === 'transparent' ||
          e.attendees?.some(a => a.self && a.responseStatus === 'declined')) continue;
      if (!e.start || !e.end) throw new Error('Incomplete event.');
      const range = interval(e.start, e.end, zone);
      const prior = busy.get(e.id);
      if (prior && (prior.start !== range.start || prior.end !== range.end)) throw new Error('Calendar changed during check.');
      busy.set(e.id, range);
    }
    if (!result.nextPageToken) return { zone, busy };
    pageToken = result.nextPageToken;
    if (seen.has(pageToken)) throw new Error('Repeated page token.');
    seen.add(pageToken);
  }
  throw new Error('Calendar has more pages.');
}

type Change = { tool: string; input: unknown };
export async function checkCalendar(apps: GoogleApps, call: Change, options: Options, signal: AbortSignal, permitted: () => boolean) {
  const name = call.tool.slice(PREFIX.length);
  const schema = name === 'create_event' ? z.object({ ...createEvent, account: z.email() }) : z.object({ ...updateEvent, account: z.email() });
  const input = options.slot && call.input && typeof call.input === 'object' ? { ...call.input, ...options.slot } : call.input;
  const event = schema.safeParse(input).data;
  if (!event) throw new Error('Check the event details. For a repeated hour, specify the UTC offset for each time.');
  const { account, calendarId } = event;
  const connection = apps.connection('calendar', account);
  if (!connection) throw new Error('Reconnect the selected Google Calendar account.');
  const { google, current } = apps.watchedRequestsFor('calendar', connection.id, signal, permitted);
  const target = 'eventId' in event ? await asked(Target, google({
    api: 'calendar', path: eventsPath(calendarId) + '/' + encodeURIComponent(event.eventId),
    query: { fields: 'id,etag,start,end,recurrence,status,attendees(email),attendeesOmitted' },
  })).catch((error: unknown) => { throw new Error(`Could not verify the event and its guests on ${calendarId}. Check access and try again.`, { cause: error }); }) : undefined;
  if ('eventId' in event && (target?.id !== event.eventId || target.status === 'cancelled' || target.attendeesOmitted)) {
    throw new Error('The event or guest list is unavailable. Review the event in Google Calendar.');
  }
  if (target?.recurrence?.length) throw new Error('Choose one occurrence. A series change needs a check for every occurrence.');
  const start = event.start ?? target?.start;
  const end = event.end ?? target?.end;
  if (!start || !end || start.includes('T') !== end.includes('T') || !(Date.parse(start) < Date.parse(end))) {
    throw new Error('Choose an end after the start. Use two dates or two times with offsets.');
  }
  const timed = start.includes('T');
  // An all-day draft gets its zone from the target calendar's first page.
  const bounds = { start: Date.parse(start) - (timed ? 1000 : DAY), end: Date.parse(end) + (timed ? 8 * 3600000 : DAY) };
  const normalize = (id: string) => id.toLowerCase() === account.toLowerCase() ? 'primary' : id;
  const calendars = [...new Set([calendarId, ...options.calendars].map(normalize))];
  const busy: (Interval & { key: string })[] = [];
  let zone = '';
  for (const id of calendars) {
    const result = await availability(google, id, bounds, id === normalize(calendarId) ? target?.id : undefined)
      .catch((error: unknown) => { throw new Error(`Could not check all events on ${id}. Check Calendar access and try again.`, { cause: error }); });
    if (!zone) zone = result.zone;
    for (const [eventId, range] of result.busy) busy.push({ ...range, key: digest(id, eventId) });
  }
  if (!current()) throw new Error('Calendar access changed. Check again.');
  const proposed = interval(start, end, zone);
  busy.sort((a, b) => a.start - b.start || a.key.localeCompare(b.key));
  const overlaps = busy.filter(e => e.start < proposed.end && e.end > proposed.start);
  const duration = proposed.end - proposed.start;
  let next = proposed.start;
  for (const e of busy) {
    if (e.start >= next + duration) break;
    if (e.end > next) next = e.end;
  }
  const alternative = timed && next > proposed.start && next + duration <= bounds.end ? { start: iso(next), end: iso(next + duration) } : undefined;
  const previousGuests = target?.attendees.map(a => a.email) ?? [];
  const preview = {
    account, calendars, start, end, zone,
    title: event.title, description: event.description, location: event.location,
    previousGuests, guests: event.attendees ?? previousGuests,
    ...(target && { previous: { start: target.start, end: target.end } }),
    overlaps: overlaps.map(e => ({ start: iso(e.start), end: iso(e.end) })), alternative,
  };
  const revision = digest(connection.id, connection.generation, JSON.stringify([event, target, calendars, zone, start, end, overlaps]));
  return { preview, revision, generation: connection.generation, async save() {
    const tool = TOOLS.calendar.find(t => t.name === name);
    if (!tool || !current()) throw new Error('Calendar access changed. Check again.');
    const saved = await tool.run(event, request => google(target ? { ...request, ifMatch: target.etag } : request));
    return z.object({ id: z.string(), htmlLink: z.string().optional(), start: When.optional(), end: When.optional() }).parse(saved);
  } };
}
