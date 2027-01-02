import { expect, test } from 'vitest';
import { Permissions, withRule } from '../src/settings/permissions';
import { breakdown, compact, tokensIn, Usage, usageWeek } from '../src/settings/usage';

const week = usageWeek(new Date(2026, 11, 31, 15)); // A Thursday.
const day = (date: number) => new Date(2026, 11, date, 12).toISOString();

test('the week starts on Monday, also on a Sunday', () => {
  expect(week.days[0]!.getDate()).toBe(28);
  expect(week.today).toBe(3);
  expect(usageWeek(new Date(2026, 11, 27, 15)).days[0]!.getDate()).toBe(21);
});

test('usage adds up by day and by Bot', () => {
  const { calls } = Usage.parse({ calls: [
    { at: day(28), tokens: 100, botId: 'a', source: 'you' },
    { at: day(31), tokens: 300, botId: 'gone', source: 'new kind', estimated: true },
    { at: day(31), tokens: 50, botId: 'a' },
    { at: day(31), tokens: null, botId: 'a' },
    { at: day(20), tokens: 999, botId: 'a' },
  ] });
  const used = breakdown(calls, week, 'bot', new Map([['a', 'Marlow']]));
  expect(used).toMatchObject({ total: 450, missing: 1, isEstimated: true });
  expect(used.daily).toEqual([100, 0, 0, 350, 0, 0, 0]);
  expect(used.groups.map(({ name, tokens }) => [name, tokens])).toEqual([['Deleted Bots', 300], ['Marlow', 150]]);
  expect(breakdown(calls, week, 'source', new Map()).groups.map(({ name }) => name)).toEqual(['Unknown', 'You']);
});

test('token counts are short', () => {
  expect([0, 999, 1_000, 1_234_567, 999_999, 250_000, 3e9].map(compact)).toEqual(['0', '999', '1k', '1.2M', '1M', '250k', '3B']);
});

test('a limit reads the way people write it', () => {
  expect(['3M', '500k', '1,000,000', '1.5 m', '42'].map(tokensIn)).toEqual([3e6, 5e5, 1e6, 1.5e6, 42]);
  expect(['', '0', '-3', 'lots', '3x', '1.2.3'].map(tokensIn)).toEqual([null, null, null, null, null, null]);
});

test('a rule changes by its text', () => {
  expect(withRule(['a', 'b'], null, ' c ')).toEqual(['a', 'b', 'c']);
  expect(withRule(['a', 'b'], 'a', 'z')).toEqual(['z', 'b']);
  expect(withRule(['a', 'b'], 'a', null)).toEqual(['b']);
  expect(withRule(['a', 'b'], 'a', 'b')).toEqual(['b']);
  expect(withRule(['a'], 'gone', null)).toEqual(['a']);
});

test('permissions keep fields that this app does not know', () => {
  expect(Permissions.parse({ mode: 'auto', later: { x: 1 } })).toEqual({ mode: 'auto', askFirst: [], neverAsk: [], neverAllow: [], later: { x: 1 } });
});
