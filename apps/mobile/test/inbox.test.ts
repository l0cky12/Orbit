import { expect, test } from 'vitest';
import { emptyInbox, type Inbox } from '../src/intents/inbox';
import { DaemonClient, DaemonError } from '../src/api/client';
import { createChats } from '../src/state/chat';
import { createUnsent } from '../src/state/connection';
import { fakeFetch, frame, json, memoryVault, randomBytes, type Sent } from './helpers';

const at = '2026-01-01T00:00:00.000Z';
const findBot = async (id: string) => (id === 'chief' ? 'chat-1' : Promise.reject(new DaemonError('rejected', 'there is no such Bot', 404)));

type Behavior = { isRunning?: boolean; refuse?: string; refuseWith?: number; onUpload?: (startTurn: () => void) => void; isStalled?: boolean };

function setup(files: Record<string, object | string>, { isRunning = false, refuse = '', refuseWith = 413, onUpload, isStalled = false }: Behavior = {}) {
  const left = new Map(Object.entries(files).map(([name, content]) => [name, typeof content === 'string' ? content : JSON.stringify(content)]));
  const inbox: Inbox = {
    names: () => [...left.keys()].sort(),
    read: async (name) => left.get(name) ?? '',
    image: async () => ({ data: 'aGk=', bytes: 2_400 }),
    remove: (name) => void left.delete(name),
  };
  const session = { id: 'chat-1', title: 'Chief', origin: { kind: 'chat' }, status: 'idle', lastSeq: 1 };
  const events: { seq: number; [key: string]: unknown }[] = [
    { kind: 'session_created', seq: 1, at, title: 'Chief' },
    ...(isRunning ? [{ kind: 'turn_started', seq: 2, at, turnId: 't', text: 'busy' }] : []),
  ];
  const finishTurn = () => events.push({ kind: 'turn_ended', seq: events.length + 1, at, turnId: [...events].reverse().find(event => event.kind === 'turn_started')?.turnId, status: 'completed', reason: '' });
  const startTurn = () => events.push({ kind: 'turn_started', seq: events.length + 1, at, turnId: 'desktop', text: 'busy' });
  const { fetch, sent } = fakeFetch(({ url, method, body }: Sent, signal) => {
    const { pathname } = new URL(url);
    if (refuse && pathname === refuse) return json({ error: 'the request body is too large' }, refuseWith);
    if (pathname === '/v1/attachments') onUpload?.(startTurn);
    if (pathname === '/v1/attachments') return new Promise((resolve) => setTimeout(resolve, 40)).then(() => json({ path: 'attachments/0011aabb/shared.jpg' }, 201));
    if (pathname.endsWith('/messages')) {
      const { turnId, text } = body as { turnId: string; text: string };
      events.push({ kind: 'turn_started', seq: events.length + 1, at, turnId, text });
      return json({ result: 'started' }, 202);
    }
    if (pathname.endsWith('/stream'))
      return new Response(
        new ReadableStream({
          start(controller) {
            let next = 0;
            const push = () => {
              for (const event of events.slice(next)) controller.enqueue(new TextEncoder().encode(frame(event)));
              next = events.length;
            };
            push();
            const timer = setInterval(() => !isStalled && push(), 5);
            signal.addEventListener('abort', () => {
              clearInterval(timer);
              controller.error(new Error('stopped'));
            });
          },
        }),
      );
    return json(method === 'POST' ? { ...session, id: 'new-chat' } : { ...session, lastSeq: events.length });
  });
  const client = new DaemonClient({ url: 'http://100.64.0.1:7718', token: 'secret', fetch, randomBytes });
  const unsent = createUnsent(memoryVault());
  const chats = createChats(unsent);
  const run = () => emptyInbox({ inbox, client, findBot, chats, isUnsent: (chat) => chat in unsent.store.get().byChat, selection: null, patienceMs: 1_000 });
  const messages = () => sent.filter(({ url }) => new URL(url).pathname.endsWith('/messages')).map(({ url, body }) => [new URL(url).pathname.split('/')[3], (body as { text: string }).text]);
  return { run, chats, client, left, messages, unsent, finishTurn };
}

test('Ask Skydocked starts a new chat with the question', async () => {
  const { run, left, messages } = setup({ '1.json': { text: ' What is next? ' } });
  expect(await run()).toEqual({ sent: 'new-chat', waiting: null });
  expect(messages()).toEqual([['new-chat', 'What is next?']]);
  expect(left.size).toBe(0);
});

test('Send to Bot posts a link to the chat of the Bot', async () => {
  const { run, messages } = setup({ '1.json': { text: 'https://example.com/a?b=c', botId: 'chief' } });
  expect(await run()).toEqual({ sent: 'chat-1', waiting: null });
  expect(messages()).toEqual([['chat-1', 'https://example.com/a?b=c']]);
});

test('uploads a shared image, and names it the way agentd reads it', async () => {
  const { run, messages } = setup({ '1.json': { text: '', botId: 'chief', image: '1.jpg' } });
  await run();
  expect(messages()).toEqual([['chat-1', 'I am sharing this image with you.\n\nAttached file: attachments/0011aabb/shared.jpg (image/jpeg, 2 KB)']]);
});

test('keeps every request for a Bot that is still working, and sends them one by one', async () => {
  const { run, left, messages, finishTurn } = setup({ '1.json': { text: 'one', botId: 'chief' }, '2.json': { text: 'two', botId: 'chief' } }, { isRunning: true });
  expect(await run()).toEqual({ sent: null, waiting: 'chat-1' });
  expect([messages(), left.size]).toEqual([[], 2]);
  finishTurn();
  expect(await run()).toEqual({ sent: 'chat-1', waiting: 'chat-1' });
  expect(messages()).toEqual([['chat-1', 'one']]);
  finishTurn();
  expect(await run()).toEqual({ sent: 'chat-1', waiting: null });
  expect(messages().map(([, text]) => text)).toEqual(['one', 'two']);
  expect(left.size).toBe(0);
});

test('keeps an image when the Bot starts to work during the upload', async () => {
  const { run, left, messages } = setup({ '1.json': { text: '', botId: 'chief', image: '1.jpg' } }, { onUpload: (startTurn) => startTurn() });
  expect(await run()).toEqual({ sent: null, waiting: 'chat-1' });
  expect([messages(), left.size]).toEqual([[], 1]);
});

test('goes on after a message that the computer took while the stream showed nothing', async () => {
  const { run, messages, finishTurn } = setup({ '1.json': { text: 'one', botId: 'chief' }, '2.json': { text: 'two', botId: 'chief' } }, { isStalled: true });
  expect(await run()).toEqual({ sent: 'chat-1', waiting: 'chat-1' });
  finishTurn();
  expect(await run()).toEqual({ sent: 'chat-1', waiting: null });
  expect(messages().map(([, text]) => text)).toEqual(['one', 'two']);
});

test('is not blocked by a message from the app that arrived after its chat was closed', async () => {
  const { run, chats, client, messages, finishTurn } = setup({ '1.json': { text: 'shared', botId: 'chief' } });
  const chat = chats.open({ client, sessionId: 'chat-1' });
  await chat.send('typed');
  expect(chat.store.get().outgoing).not.toBeNull();
  finishTurn();
  expect(await run()).toEqual({ sent: 'chat-1', waiting: null });
  expect(messages().map(([, text]) => text)).toEqual(['typed', 'shared']);
});

test('starts a chat of its own for each question', async () => {
  const { run, messages } = setup({ '1.json': { text: 'one' }, '2.json': { text: 'two' } });
  await run();
  expect(messages().map(([, text]) => text)).toEqual(['one', 'two']);
});

test('keeps a new question while an older one was not sent yet', async () => {
  const { run, left, messages, unsent } = setup({ '1.json': { text: 'second' } });
  unsent.keep('new', { turnId: 'x', text: 'first', problem: 'offline' });
  expect(await run()).toEqual({ sent: null, waiting: 'new' });
  expect([messages(), left.size]).toEqual([[], 1]);
});

test('drops a request for a Bot that is gone, and an image that is refused', async () => {
  const gone = setup({ '1.json': { text: 'hi', botId: 'nobody' } });
  await expect(gone.run()).rejects.toThrow('no longer has this Bot');
  const large = setup({ '1.json': { text: '', image: '1.jpg' } }, { refuse: '/v1/attachments' });
  await expect(large.run()).rejects.toThrow('Skydocked refused the image. the request body is too large');
  expect([gone.left.size, large.left.size]).toEqual([0, 0]);
});

test('keeps an image while Skydocked does not run on the computer', async () => {
  const { run, left } = setup({ '1.json': { text: '', image: '1.jpg' } }, { refuse: '/v1/attachments', refuseWith: 502 });
  await expect(run()).rejects.toBeInstanceOf(DaemonError);
  expect(left.size).toBe(1);
});

test('throws away a file it cannot read, and still sends the next one', async () => {
  const { run, left, messages } = setup({ '1.json': '{"text":', '2.json': { text: '  ' }, '3.json': '[]', '4.json': { text: 'fine' } });
  await run();
  expect(messages()).toEqual([['new-chat', 'fine']]);
  expect(left.size).toBe(0);
});
