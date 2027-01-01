import { expect, test } from 'vitest';
import { DaemonError } from '../src/api/client';
import { parseLink, redirectLink } from '../src/notifications/links';
import { findChat } from '../src/notifications/target';

test.each([
  ['orbit://bot/chief-of-staff', { kind: 'bot', id: 'chief-of-staff' }, '/open/bot/chief-of-staff'],
  ['orbit://chat/7d0c2f3e-1111-4222-8333-944455556666', { kind: 'chat', id: '7d0c2f3e-1111-4222-8333-944455556666' }, '/chat/7d0c2f3e-1111-4222-8333-944455556666'],
  ['orbit://card/7d0c2f3e-1111-4222-8333-944455556666.toolu_01AbC', { kind: 'card', id: '7d0c2f3e-1111-4222-8333-944455556666.toolu_01AbC' }, '/open/card/7d0c2f3e-1111-4222-8333-944455556666.toolu_01AbC'],
  ['skydocked://chat/abc', { kind: 'chat', id: 'abc' }, '/chat/abc'],
  ['Skydocked://Card/call%3A1/', { kind: 'card', id: 'call:1' }, '/open/card/call%3A1'],
  ['ORBIT://Card/call%3A1/', { kind: 'card', id: 'call:1' }, '/open/card/call%3A1'],
  ['orbit://chat/abc?draft=send%20this#now', { kind: 'chat', id: 'abc' }, '/chat/abc'],
])('%s opens its target', (url, link, path) => {
  expect(parseLink(url)).toEqual(link);
  expect(redirectLink(url, false)).toBe(path);
  expect(redirectLink(url, true)).toBe(path);
});

test.each([
  'orbit://',
  'orbit:///',
  'orbit://inbox',
  'orbit://bot',
  'orbit://bot/',
  'orbit://bots/abc',
  'orbit://chat/a/b',
  'orbit://chat/%E0%A4%A',
  ...['bot', 'chat', 'card'].flatMap(kind => ['%', '%A', '%zz', '%E0%A4%A'].map(id => 'orbit://' + kind + '/' + encodeURIComponent(id))),
  'orbit://chat/..',
  'orbit://chat/%2e%2e%2fsettings',
  'orbit://chat/a%2Fb',
  'orbit://chat/a%00b',
  'orbit://chat/%20',
  `orbit://chat/${'a'.repeat(301)}`,
  'orbit:chat/abc',
])('%s opens no target and does not fail', (url) => {
  expect(parseLink(url)).toBeNull();
  expect(redirectLink(url, false)).toBeNull();
  expect(redirectLink(url, true)).toBe('/');
});

test('ignores what is not a link, and leaves the address of Expo Go alone', () => {
  for (const other of [undefined, null, 7, {}, '', 'https://example.com/chat/abc']) expect(parseLink(other)).toBeNull();
  expect(redirectLink('exp://100.64.0.1:8081/--/chat/abc', true)).toBe('exp://100.64.0.1:8081/--/chat/abc');
});

const missing = () => Promise.reject(new DaemonError('rejected', 'there is no such Bot', 404));
const api = {
  bot: async (id: string) => (id === 'chief' ? { id, name: 'Chief', sessionId: 'newest' } : missing()),
  card: async (id: string) => (id === 'known' ? { sessionId: 'with-card' } : missing()),
};

test('finds the chat of a Bot and of a card, and passes on that one is missing', async () => {
  expect(await findChat(api, 'bot', 'chief')).toBe('newest');
  expect(await findChat(api, 'card', 'known')).toBe('with-card');
  for (const kind of ['bot', 'card'] as const) await expect(findChat(api, kind, 'gone')).rejects.toMatchObject({ status: 404 });
});
