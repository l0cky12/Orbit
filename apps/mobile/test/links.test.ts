import { expect, test } from 'vitest';
import { DaemonError } from '../src/api/client';
import { parseLink, redirectLink } from '../src/notifications/links';
import { findChat } from '../src/notifications/target';

test.each([
  ['orbit://bot/chief-of-staff', { kind: 'bot', id: 'chief-of-staff' }, '/open/bot/chief-of-staff'],
  ['orbit://chat/7d0c2f3e-1111-4222-8333-944455556666', { kind: 'chat', id: '7d0c2f3e-1111-4222-8333-944455556666' }, '/chat/7d0c2f3e-1111-4222-8333-944455556666'],
  ['orbit://card/toolu_01AbC', { kind: 'card', id: 'toolu_01AbC' }, '/open/card/toolu_01AbC'],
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
  'orbit://chat/..',
  'orbit://chat/%2e%2e%2fsettings',
  'orbit://chat/a%2Fb',
  'orbit://chat/a%00b',
  'orbit://chat/%20',
  `orbit://chat/${'a'.repeat(201)}`,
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

const missing = () => Promise.reject(new DaemonError('rejected', 'there is no such session', 404));
const source = {
  bots: async () => [{ id: 'chief', name: 'Chief', sessionId: 'newest' }],
  card: async (id: string) => (id === 'known' ? { sessionId: 'with-card' } : missing()),
  session: async (id: string) => (id === 'old' ? { id, title: '', origin: { kind: 'chat' }, status: 'idle' as const, lastSeq: 1 } : missing()),
};

test('finds the chat of a Bot, of an older chat and of a card', async () => {
  expect(await findChat(source, 'bot', 'chief')).toBe('newest');
  expect(await findChat(source, 'bot', 'old')).toBe('old');
  expect(await findChat(source, 'card', 'known')).toBe('with-card');
});

test.each([
  ['bot', 'gone'],
  ['card', 'gone'],
  ['settings', 'x'],
])('reports a missing %s as not found', async (kind, id) => {
  await expect(findChat(source, kind, id)).rejects.toMatchObject({ problem: 'rejected', status: 404 });
});
