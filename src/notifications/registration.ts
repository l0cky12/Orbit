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

const localTime = (timezone: string, at: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

export function isQuiet({ start, end, timezone }: QuietHours, at: Date): boolean {
  const time = localTime(timezone, at);
  return start < end ? time >= start && time < end : time >= start || time < end;
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export const minutesUntilQuiet = ({ start, timezone }: QuietHours, at: Date): number =>
  (minutesOf(start) - minutesOf(localTime(timezone, at)) + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY;
