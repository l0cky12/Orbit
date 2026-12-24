import { expect, test, vi } from 'vitest';
import { DaemonError } from '../src/api/client';
import { AgentEvent, type Session } from '../src/api/schema';
import { createChat, selectionOf, titleFrom } from '../src/state/chat';

const at = '2026-01-01T00:00:00.000Z';
const offline = () => new DaemonError('unreachable', 'offline');

/** A daemon in memory: `say` appends an event, and every open stream gets it. */
function fakeDaemon() {
  const log: AgentEvent[] = [];
  let wake = () => {};
  let cut = false;
  const session = (): Session => ({ id: 's1', title: 'T', origin: { kind: 'chat' }, status: 'idle', lastSeq: log.length });
  const say = (body: Record<string, unknown>) => {
    log.push(AgentEvent.parse({ at, turnId: 't1', ...body, seq: log.length + 1 }));
    wake();
  };
  const client = {
    session: vi.fn(async () => session()),
    createSession: vi.fn(async (title: string) => (say({ kind: 'session_created', title }), session())),
    post: vi.fn(async (_: string, { text, turnId }: { text: string; turnId: string }) => (say({ kind: 'turn_started', text, turnId }), { result: 'started' as const })),
    stop: vi.fn(async (_: string, turnId: string) => (say({ kind: 'turn_ended', turnId, status: 'cancelled', reason: '' }), { result: 'stopped' as const })),
    decide: vi.fn(async (): Promise<unknown> => ({})),
    async *stream(_: string, after: number, signal: AbortSignal) {
      let cursor = after;
      signal.addEventListener('abort', () => wake());
      while (!signal.aborted) {
        if (cut) {
          cut = false;
          throw offline();
        }
        const waiting = new Promise<void>((resolve) => (wake = resolve));
        const page = log.slice(cursor);
        cursor = log.length;
        if (page.length > 0) yield page;
        else await waiting;
      }
    },
  };
  return { client, say, cutConnection: () => ((cut = true), wake()) };
}

function open(sessionId: string | null, daemon = fakeDaemon()) {
  let id = 0;
  const waits: number[] = [];
  const chat = createChat({ client: daemon.client, sessionId, newId: () => `t${(id += 1)}`, wait: async (ms) => void waits.push(ms) });
  chat.resume();
  return { ...daemon, chat, waits, state: chat.store.get };
}
const texts = (state: ReturnType<ReturnType<typeof createChat>['store']['get']>) => state.transcript.entries.map((entry) => (entry.kind === 'call' ? entry.title : entry.text));

test('the first message makes the conversation, and the reply arrives on its own', async () => {
  const { chat, client, say, state } = open(null);
  await chat.send('  Plan my week\nplease ');
  expect(client.createSession).toHaveBeenCalledWith('Plan my week');
  await vi.waitFor(() => expect(state()).toMatchObject({ sessionId: 's1', phase: 'ready', outgoing: null, transcript: { turnId: 't1' } }));
  say({ kind: 'assistant_message', content: [{ type: 'text', text: 'Sure.' }], model: 'm' });
  say({ kind: 'turn_ended', status: 'completed', reason: '' });
  await vi.waitFor(() => expect(texts(state())).toEqual(['Plan my week\nplease', 'Sure.']));
  expect(state().transcript.turnId).toBeNull();
});

test('a message that did not go out can be sent again as the same turn', async () => {
  const { chat, client, state } = open(null);
  client.post.mockRejectedValueOnce(offline());
  await chat.send('hello');
  expect(state().outgoing).toEqual({ turnId: 't1', text: 'hello', problem: 'offline' });
  await chat.retry();
  expect(client.createSession).toHaveBeenCalledTimes(1);
  expect(client.post.mock.calls.map(([, { turnId }]) => turnId)).toEqual(['t1', 't1']);
  await vi.waitFor(() => expect(state().outgoing).toBeNull());
});

test('stop ends the running turn', async () => {
  const { chat, client, state } = open(null);
  await chat.send('count to a million');
  await vi.waitFor(() => expect(state().transcript.turnId).toBe('t1'));
  await chat.stop();
  expect(client.stop).toHaveBeenCalledWith('s1', 't1');
  await vi.waitFor(() => expect(state()).toMatchObject({ stopping: false, transcript: { turnId: null } }));
  expect(texts(state()).at(-1)).toBe('Stopped');
});

test('a stop that fails says so and can be tried again', async () => {
  const { chat, client, state } = open(null);
  await chat.send('go');
  await vi.waitFor(() => expect(state().transcript.turnId).toBe('t1'));
  client.stop.mockRejectedValueOnce(offline());
  await chat.stop();
  expect(state()).toMatchObject({ stopping: false, problem: expect.stringContaining('Could not stop') });
  await chat.stop();
  expect(client.stop).toHaveBeenCalledTimes(2);
});

test('a lost connection comes back without losing or repeating anything', async () => {
  const { chat, say, cutConnection, waits, state } = open(null);
  await chat.send('hi');
  await vi.waitFor(() => expect(state().transcript.turnId).toBe('t1'));
  cutConnection();
  say({ kind: 'assistant_message', content: [{ type: 'text', text: 'Still here.' }], model: 'm' });
  await vi.waitFor(() => expect(texts(state())).toEqual(['hi', 'Still here.']));
  expect(waits).toEqual([1_000]);
  expect(state().link).toBe('live');
});

test('in the background it lets go of the connection, and in front it catches up', async () => {
  const { chat, say, state } = open(null);
  await chat.send('hi');
  await vi.waitFor(() => expect(state().transcript.turnId).toBe('t1'));
  chat.pause();
  say({ kind: 'turn_ended', status: 'completed', reason: '' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(state().transcript.turnId).toBe('t1');
  chat.resume();
  await vi.waitFor(() => expect(state().transcript.turnId).toBeNull());
});

test('a conversation that is gone is final until you try again', async () => {
  const daemon = fakeDaemon();
  daemon.client.session.mockRejectedValueOnce(new DaemonError('rejected', 'there is no such session', 404));
  daemon.say({ kind: 'session_created', title: 'Old' });
  const { chat, state, waits } = open('s1', daemon);
  await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'failed', problem: 'there is no such session' }));
  expect(waits).toEqual([]);
  chat.pause();
  chat.resume();
  await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'ready', problem: null }));
});

test('a chat keeps the model of its last turn until you choose another', async () => {
  const daemon = fakeDaemon();
  daemon.say({ kind: 'session_created', title: 'Old' });
  daemon.say({ kind: 'turn_started', text: 'hi', selection: { provider: 'codex-cli', model: 'gpt', effort: 'low' } });
  daemon.say({ kind: 'turn_ended', status: 'completed', reason: '' });
  const { chat, client, state } = open('s1', daemon);
  await vi.waitFor(() => expect(state().phase).toBe('ready'));
  expect(selectionOf(state())).toEqual({ provider: 'codex-cli', model: 'gpt', effort: 'low' });
  chat.choose({ provider: 'claude-cli', model: 'opus' });
  await chat.send('again');
  expect(client.post).toHaveBeenLastCalledWith('s1', expect.objectContaining({ selection: { provider: 'claude-cli', model: 'opus' } }));
});

test('titles are one short line', () => {
  expect(titleFrom('\n  Hello there \nmore')).toBe('Hello there');
  expect(titleFrom('## Fix **this** `file_name`')).toBe('Fix this file_name');
  expect(titleFrom('x'.repeat(200))).toHaveLength(60);
});
