import { expect, test } from 'vitest';
import { emptyInbox, parseRequest, type Inbox } from '../src/intents/inbox';
import { DaemonClient } from '../src/api/client';
import { createChats } from '../src/state/chat';
import { createUnsent } from '../src/state/connection';
import { fakeFetch, frame, json, memoryVault, randomBytes, type Sent } from './helpers';

const at = '2026-01-01T00:00:00.000Z';
const bots = async () => [{ id: 'chief', name: 'Chief', sessionId: 'chat-1' }];

function setup(files: Record<string, object | string>, { isRunning = false, refuse = '' } = {}) {
  const left = new Map(Object.entries(files).map(([name, content]) => [name, typeof content === 'string' ? content : JSON.stringify(content)]));
  const inbox: Inbox = {
    names: () => [...left.keys()].sort(),
    read: async (name) => left.get(name) ?? '',
    image: async () => ({ data: 'aGk=', bytes: 2_400 }),
    remove: (name) => void left.delete(name),
  };
  const session = { id: 'chat-1', title: 'Chief', origin: { kind: 'chat' }, status: 'idle', lastSeq: isRunning ? 2 : 1 };
  const events = [
    { kind: 'session_created', seq: 1, at, title: 'Chief' },
    ...(isRunning ? [{ kind: 'turn_started', seq: 2, at, turnId: 't', text: 'busy' }] : []),
  ];
  const { fetch, sent } = fakeFetch(({ url, method }: Sent, signal) => {
    const { pathname } = new URL(url);
    if (refuse && pathname === refuse) return json({ error: 'the request body is too large' }, 413);
    if (pathname === '/v1/attachments') return json({ path: 'attachments/0011aabb/shared.jpg' }, 201);
    if (pathname.endsWith('/messages')) return json({ result: 'started' }, 202);
    if (pathname.endsWith('/stream'))
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const event of events) controller.enqueue(new TextEncoder().encode(frame(event)));
            signal.addEventListener('abort', () => controller.error(new Error('stopped')));
          },
        }),
      );
    return json(method === 'POST' ? { ...session, id: 'new-chat' } : session);
  });
  const client = new DaemonClient({ url: 'http://100.64.0.1:7718', token: 'secret', fetch, randomBytes });
  const unsent = createUnsent(memoryVault());
  const run = () => emptyInbox({ inbox, client, bots, chats: createChats(unsent), selection: null });
  const messages = () => sent.filter(({ url }) => url.endsWith('/messages')).map(({ url, body }) => [new URL(url).pathname.split('/')[3], (body as { text: string }).text]);
  return { run, left, messages, unsent };
}

test('Ask Orbit starts a new chat with the question', async () => {
  const { run, left, messages } = setup({ '1.json': { text: ' What is next? ' } });
  expect(await run()).toEqual({ id: 'new-chat', draft: '' });
  expect(messages()).toEqual([['new-chat', 'What is next?']]);
  expect(left.size).toBe(0);
});

test('Send to Bot posts a link to the chat of the Bot', async () => {
  const { run, messages } = setup({ '1.json': { text: 'https://example.com/a?b=c', botId: 'chief' } });
  expect(await run()).toEqual({ id: 'chat-1', draft: '' });
  expect(messages()).toEqual([['chat-1', 'https://example.com/a?b=c']]);
});

test('uploads a shared image, and names it the way agentd reads it', async () => {
  const { run, messages } = setup({ '1.json': { text: '', botId: 'chief', image: '1.jpg' } });
  await run();
  expect(messages()).toEqual([['chat-1', 'I am sharing this image with you.\n\nAttached file: attachments/0011aabb/shared.jpg (image/jpeg, 2 KB)']]);
});

test('puts the text in the message field when the Bot is still working', async () => {
  const { run, left, messages } = setup({ '1.json': { text: 'later', botId: 'chief' } }, { isRunning: true });
  expect(await run()).toEqual({ id: 'chat-1', draft: 'later' });
  expect(messages()).toEqual([]);
  expect(left.size).toBe(0);
});

test('keeps a new question as a draft when an older one was not sent yet', async () => {
  const { run, messages, unsent } = setup({ '1.json': { text: 'second' } });
  unsent.keep('new', { turnId: 'x', text: 'first', problem: 'offline' });
  expect(await run()).toEqual({ id: 'new', draft: 'second' });
  expect(messages()).toEqual([]);
});

test('drops a request for a Bot that is gone, and an image that is refused', async () => {
  const gone = setup({ '1.json': { text: 'hi', botId: 'nobody' } });
  await expect(gone.run()).rejects.toThrow('no longer has this Bot');
  const large = setup({ '1.json': { text: '', image: '1.jpg' } }, { refuse: '/v1/attachments' });
  await expect(large.run()).rejects.toThrow('Orbit refused the image. the request body is too large');
  expect([gone.left.size, large.left.size]).toEqual([0, 0]);
});

test('throws away a file it cannot read, and still sends the next one', async () => {
  const { run, left, messages } = setup({ '1.json': '{"text":', '2.json': { text: '  ' }, '3.json': { text: 'fine' } });
  await run();
  expect(messages()).toEqual([['new-chat', 'fine']]);
  expect(left.size).toBe(0);
  expect(parseRequest('[]')).toBeNull();
});
