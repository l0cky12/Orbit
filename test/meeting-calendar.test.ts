import { expect, it } from 'vitest';
import type { GoogleApps } from '../src/google/apps.js';
import { callsNow } from '../src/meet/calendar.js';
import { defaults } from '../src/permissions.js';

const NOW = Date.parse('2027-01-05T15:00:00Z');
const at = (minutes: number) => ({ dateTime: new Date(NOW + minutes * 60_000).toISOString() });
const event = (code: string, from: number, to: number, more: object = {}) => ({ status: 'confirmed', summary: `Call ${code}`, hangoutLink: `https://meet.google.com/${code}`, start: at(from), end: at(to), ...more });
const free = { permissions: defaults, ruleFor: () => null };

function calendars(...accounts: (object[] | Error)[]) {
  const asked: unknown[] = [];
  const google = {
    connected: () => accounts.map((_, index) => `${index}@example.com`),
    connection: (_: string, email: string) => ({ id: email, generation: '1', preferred: email }),
    watchedRequestsFor: (_: string, id: string) => ({
      current: () => true,
      google: async (request: unknown) => {
        asked.push(request);
        const items = accounts[Number(id.split('@')[0])];
        if (items instanceof Error) throw items;
        return { items };
      },
    }),
  } as unknown as Pick<GoogleApps, 'connected' | 'connection' | 'watchedRequestsFor'>;
  return { google, asked };
}
const codes = async (...accounts: Parameters<typeof calendars>) => (await callsNow(calendars(...accounts).google, free, NOW))?.map(({ code }) => code);

it('finds the calls that go on now or start within ten minutes', async () => {
  expect(await codes([
    event('now-aaaa-aaa', -20, 40), event('son-aaaa-aaa', 9, 30), event('lat-aaaa-aaa', 11, 30), event('old-aaaa-aaa', -60, 0),
    event('off-aaaa-aaa', -5, 30, { status: 'cancelled' }), event('dec-aaaa-aaa', -5, 30, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    { summary: 'Lunch', start: at(-5), end: at(30) }, event('day-aaaa-aaa', 0, 0, { start: {}, end: {} }), event('bad-aaaa-aaa', -5, 30, { hangoutLink: 'https://evil.example/now-aaaa-aaa' }),
  ])).toEqual(['now-aaaa-aaa', 'son-aaaa-aaa']);
});

it('counts a call that two calendars share once, and goes on when one calendar fails', async () => {
  expect(await codes([event('one-aaaa-aaa', -5, 30)], [event('one-aaaa-aaa', -5, 30)], new Error('offline'))).toEqual(['one-aaaa-aaa']);
});

it('gives the title and the guests, without rooms, the user and people who declined', async () => {
  const attendees = [{ self: true, displayName: 'Me' }, { displayName: 'Priya Shah' }, { displayName: 'Room 4', resource: true }, { displayName: 'Kevin Wu', responseStatus: 'declined' }, { responseStatus: 'accepted' }];
  expect(await callsNow(calendars([event('one-aaaa-aaa', -5, 30, { attendees })]).google, free, NOW)).toEqual([{ code: 'one-aaaa-aaa', title: 'Call one-aaaa-aaa', guests: ['Priya Shah'] }]);
});

it('gives nothing without a calendar, and asks none that the user blocked', async () => {
  expect(await codes()).toBeUndefined();
  expect(await codes(new Error('offline'))).toBeUndefined();
  const { google, asked } = calendars([event('one-aaaa-aaa', -5, 30)]);
  expect(await callsNow(google, { permissions: defaults, ruleFor: () => 'deny' }, NOW)).toBeNull();
  expect(await callsNow(google, { permissions: { ...defaults, groups: { 'mcp__orbit-calendar:reads': 'deny' } }, ruleFor: () => null }, NOW)).toBeNull();
  expect(asked).toEqual([]);
});
