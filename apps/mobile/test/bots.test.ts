import { expect, test } from 'vitest';
import { AgentEvent, Session } from '../src/api/schema';
import { findRows, rowsOf, rowTime, statusOf } from '../src/bots/list';
import { createPreviews, lastSaid, plain } from '../src/bots/preview';
import { HomeProfile } from '../src/bots/schema';
import { spokenTurn } from '../src/state/transcript';

const at = '2026-12-31T10:00:00.000Z';
const events = (...list: object[]) => list.map((event, index) => AgentEvent.parse({ id: `e${index}`, sessionId: 's', seq: index + 1, turnId: 't', at, ...event }));
const said = (text: string) => ({ kind: 'assistant_message', content: [{ type: 'text', text }], model: 'm' });
const asked = (text: string, more = {}) => ({ kind: 'turn_started', text, ...more });
const session = (id: string, more = {}) => Session.parse({ id, title: id, origin: { kind: 'bot' }, status: 'idle', lastSeq: 5, ...more });
const empty = { rooms: [], looks: new Map(), previews: new Map(), unsent: {}, drafts: {}, seen: {} };
const bot = (id: string) => ({ id, name: id, sessionId: `s-${id}` }) as never;

test('a preview is one plain line', () => {
  expect(plain('## Done\n\n- **Two** [links](https://a.b) and `code`')).toBe('Done Two links and code');
});

test('the preview names the user, and not another Bot', () => {
  expect(lastSaid(events(asked('hi'), said('hello')))).toEqual({ text: 'hello', at });
  expect(lastSaid(events(said('hello'), asked('thanks')))?.text).toBe('You: thanks');
  expect(lastSaid([])).toBeNull();
});

test('the preview skips a voice call', () => {
  const turnId = spokenTurn('1');
  expect(lastSaid(events(said('typed reply'), asked('hi', { turnId }), { ...said('spoken reply'), turnId }))?.text).toBe('typed reply');
});

test('previews look further back after a long run of tools, and read a quiet chat once', async () => {
  const asks: number[] = [];
  const read = createPreviews(async (_id, after) => {
    asks.push(after);
    return after < 100 ? events(said('found')) : [];
  });
  const chats = [{ id: 's', lastSeq: 250 }];
  expect((await read(chats)).get('s')?.text).toBe('found');
  await read(chats);
  expect(asks).toEqual([210, 50]);
});

test('a chat that cannot be read has no preview, and the others keep theirs', async () => {
  const read = createPreviews(async (id) => {
    if (id === 'bad') throw new Error('no');
    return events(said('fine'));
  });
  expect([...(await read([{ id: 'bad', lastSeq: 1 }, { id: 'good', lastSeq: 1 }])).keys()]).toEqual(['good']);
});

test('the status puts what the user must do first', () => {
  expect(statusOf('running', true, true)).toBe('Not sent');
  expect(statusOf('waiting_approval', false, true)).toBe('Needs you');
  expect(statusOf('running', false, true)).toBe('Working');
  expect(statusOf('idle', false, true)).toBe('Draft');
  expect(statusOf('idle', false, false)).toBe('Idle');
});

test('pinned Bots come first, then the newest', () => {
  const looks = new Map([['pin', { shape: 'gem', color: 'red', pinned: true }]]);
  const previews = new Map([['s-old', { text: 'a', at: '2026-01-01T00:00:00Z' }], ['s-new', { text: 'b', at: '2026-02-01T00:00:00Z' }]]);
  const rows = rowsOf({ ...empty, bots: ['old', 'new', 'pin'].map(bot), sessions: [], looks, previews });
  expect(rows.map(({ name }) => name)).toEqual(['pin', 'new', 'old']);
});

test('a chat is unread only after the phone saw an older state of it', () => {
  const rows = rowsOf({ ...empty, bots: ['a', 'b', 'c'].map(bot), sessions: ['s-a', 's-b', 's-c'].map((id) => session(id)), seen: { 's-a': 4, 's-b': 5 } });
  expect(rows.map(({ isUnread }) => isUnread)).toEqual([true, false, false]);
});

test('an archived Bot shows only in a search', () => {
  const rows = rowsOf({ ...empty, bots: ['shown', 'archived'].map(bot), sessions: [], looks: new Map([['archived', { shape: '', color: '', hidden: true }]]) });
  expect(findRows(rows, '').map(({ name }) => name)).toEqual(['shown']);
  expect(findRows(rows, 'ARCH').map(({ name }) => name)).toEqual(['archived']);
  expect(findRows(rows, 'nothing')).toEqual([]);
});

test('an unknown look still gives a Bot', () => {
  const { bots } = HomeProfile.parse({ bots: [{ id: 'a', profile: { shape: 7, color: null, photo: 'https://a.b/c.png', pinned: 'yes' } }, { id: 'b', profile: 'x' }] });
  expect(bots[0]!.profile).toMatchObject({ shape: 'pebble', color: '', photo: undefined, pinned: undefined });
  expect(bots[1]!.profile).toBeNull();
});

test('the time of a row gets shorter with age', () => {
  const now = new Date(2026, 11, 31, 9);
  expect(rowTime(new Date(2026, 11, 31, 8, 5).toISOString(), now)).toContain('8:05');
  expect(rowTime(new Date(2026, 11, 30, 23).toISOString(), now)).toBe('Yesterday');
  expect(rowTime(new Date(2026, 11, 29).toISOString(), now)).toBe(new Date(2026, 11, 29).toLocaleDateString(undefined, { weekday: 'short' }));
  expect(rowTime('bad', now)).toBe('');
});
