import { z } from 'zod';
import { isPrivateUrl } from '../mcp/store.js';

const MINUTES_PER_DAY = 1_440;
const TimeOfDay = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'must be a time from 00:00 to 23:59');

function isTimezone(name: string): boolean {
  try {
    return Intl.DateTimeFormat('en', { timeZone: name }).format() !== '';
  } catch {
    return false;
  }
}

export const QuietHours = z
  .strictObject({ start: TimeOfDay, end: TimeOfDay, timezone: z.string().min(1).max(100).refine(isTimezone, 'must be a timezone such as Europe/Berlin') })
  .refine(({ start, end }) => start !== end, 'must not start and end at the same time');
export type QuietHours = z.infer<typeof QuietHours>;

/** Whoever knows an ntfy topic can read it, so a topic must be too long to guess. */
const WebhookUrl = z.url({ protocol: /^https?$/, abort: true }).max(500).refine((text) => {
  const { username, password, search, hash, pathname } = new URL(text);
  return isPrivateUrl(text) && !username && !password && !search && !hash && /\/[A-Za-z0-9_-]{16,64}$/.test(pathname);
}, 'must be the https address of an ntfy topic with 16 to 64 letters, digits, dashes or underscores');

export const topicOf = (webhook: string) => webhook.slice(webhook.lastIndexOf('/') + 1);

export const Registration = z.strictObject({
  apnsToken: z.string().regex(/^(?:[0-9a-fA-F]{2}){32,100}$/, 'must be an APNs device token').nullable().default(null),
  webhook: WebhookUrl.nullable().default(null),
  mutedBots: z.array(z.string().min(1).max(200)).max(500).default([]),
  quietHours: QuietHours.nullable().default(null),
  showPreview: z.boolean().default(false),
});
export type Registration = z.infer<typeof Registration>;

const localClock = (timezone: string) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function inQuietHours({ start, end }: QuietHours, time: string): boolean {
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export function isQuiet(hours: QuietHours, at: Date): boolean {
  return inQuietHours(hours, localClock(hours.timezone).format(at));
}

/** Walk real minute boundaries so a skipped or repeated local time cannot delay expiry. */
export function nextQuietStart(hours: QuietHours, at: Date): Date {
  const clock = localClock(hours.timezone);
  let quiet = inQuietHours(hours, clock.format(at));
  const minute = Math.floor(at.getTime() / 60_000);
  // A short interval can disappear entirely on the day clocks move forward.
  for (let offset = 1; offset <= 2 * MINUTES_PER_DAY; offset++) {
    const instant = (minute + offset) * 60_000;
    const next = inQuietHours(hours, clock.format(instant));
    if (next && !quiet) return new Date(instant);
    quiet = next;
  }
  return at;
}
