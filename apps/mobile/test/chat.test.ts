import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DaemonError } from '../src/api/client';
import { AgentEvent, type Session } from '../src/api/schema';
import { createChat, createChats, selectionOf, titleFrom } from '../src/state/chat';
import { createDrafts, createUnsent } from '../src/state/connection';
import { addEvents, emptyTranscript } from '../src/state/transcript';
import { memoryVault } from './helpers';
import { createCall, type Input } from '../src/voice/call';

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
    events: vi.fn(async (_: string, after: number) => log.filter(({ seq }) => seq > after)),
    createSession: vi.fn(async (title: string) => (say({ kind: 'session_created', title }), session())),
    post: vi.fn(async (_: string, { text, turnId }: { text: string; turnId: string }) => (say({ kind: 'turn_started', text, turnId }), { result: 'started' as const })),
    stop: vi.fn(async (_: string, turnId: string) => (say({ kind: 'turn_ended', turnId, status: 'cancelled', reason: '' }), { result: 'stopped' as const })),
    decide: vi.fn(async (): Promise<unknown> => ({})),
    settleQuestionCard: vi.fn(async (): Promise<unknown> => ({})),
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

function open(sessionId: string | null, daemon = fakeDaemon(), unsent = createUnsent(memoryVault())) {
  let id = 0;
  const waits: number[] = [];
  const chat = createChat({ client: daemon.client, sessionId, unsent, newId: () => `t${(id += 1)}`, wait: async (ms) => void waits.push(ms), random: () => 1 });
  chat.resume();
  return { ...daemon, chat, waits, unsent, state: chat.store.get };
}
type State = ReturnType<ReturnType<typeof createChat>['store']['get']>;
const texts = (state: State) => state.transcript.entries.map((entry) => (entry.kind === 'call' ? entry.title : entry.text));
const ready = (state: () => State) => vi.waitFor(() => expect(state().phase).toBe('ready'));
/** A promise and the function that settles it, so that a test decides when the computer answers. */
function later<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

const message = (seq: number): AgentEvent => ({
  kind: 'assistant_message', seq, at, turnId: 't1', model: 'm', content: [{ type: 'text', text: String(seq) }],
});

/** Feed one network read at a time. A stalled read can still finish after pause. */
async function replay(lastSeq: number, status: Session['status'] = 'idle') {
  const daemon = fakeDaemon();
  const cursors: number[] = [];
  let read = later<AgentEvent[] | 'end' | 'error'>();
  daemon.client.session.mockResolvedValue({ id: 's1', title: 'T', origin: { kind: 'chat' }, status, lastSeq });
  daemon.client.stream = async function* (_, after, signal) {
    cursors.push(after);
    while (!signal.aborted) {
      const batch = await read.promise;
      if (batch === 'end') return;
      if (batch === 'error') throw offline();
      yield batch;
    }
  };
  const opened = open('s1', daemon);
  await vi.advanceTimersByTimeAsync(0);
  return {
    ...opened, cursors,
    async feed(batch: AgentEvent[] | 'end' | 'error') {
      read.settle(batch);
      read = later<AgentEvent[] | 'end' | 'error'>();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe('history replay', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('history publishes the first nonempty read, then at 512 events, the stall deadline or the saved cursor', async () => {
    const { chat, state, feed } = await replay(600);
    await feed([]);
    await feed([message(1)]);
    expect(state().transcript.lastSeq).toBe(1);
    await feed([message(3)]);
    await vi.advanceTimersByTimeAsync(7);
    await feed([message(3), message(5)]);
    expect(state().transcript.lastSeq).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(texts(state())).toEqual(['1', '3', '5']);
    const bulk = Array.from({ length: 513 }, (_, i) => message(i + 6));
    await feed(bulk);
    expect(state().transcript.lastSeq).toBe(517);
    expect(state().phase).toBe('loading');
    await feed([message(600)]);
    expect(state().phase).toBe('ready');
    expect(state().transcript).toStrictEqual(addEvents(emptyTranscript, [message(1), message(3), message(5), ...bulk, message(600)]));
    expect(vi.getTimerCount()).toBe(0);
    chat.pause();
  });

  test('continuous reads flush when the deadline passes before the timer can run', async () => {
    const { chat, state, feed } = await replay(10);
    await feed([message(1)]);
    await feed([message(2)]);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(9);
    await feed([message(3)]);
    clock.mockRestore();
    expect(state().transcript.lastSeq).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    chat.pause();
  });

  test.each(['running', 'waiting_approval'] as const)('an approval during %s catch-up publishes immediately', async (status) => {
    const { chat, state, feed } = await replay(10, status);
    await feed([message(1)]);
    await feed([message(2)]);
    await feed([{ kind: 'tool_call', seq: 4, at, turnId: 't1', callId: 'c', tool: 'write_file', input: {}, access: 'needs_approval' }]);
    expect(state().transcript.entries.at(-1)).toMatchObject({ approval: 'waiting' });
    await feed([{ kind: 'waiting_approval', seq: 5, at, turnId: 't1', callId: 'c', reason: 'Write' }]);
    expect(state().transcript.entries.at(-1)).toMatchObject({ reason: 'Write' });
    expect(vi.getTimerCount()).toBe(0);
    chat.pause();
  });

  test('a read crossing the cursor and subsequent live messages and approvals publish without a timer', async () => {
    const { chat, state, feed } = await replay(10);
    await feed([message(1)]);
    await feed([message(2)]);
    await feed([message(9), message(11)]);
    expect(state().phase).toBe('ready');
    expect(texts(state())).toEqual(['1', '2', '9', '11']);
    await feed([message(12)]);
    expect(state().transcript.lastSeq).toBe(12);
    await feed([{ kind: 'tool_call', seq: 13, at, turnId: 't1', callId: 'c', tool: 'write_file', input: {}, access: 'needs_approval' }]);
    expect(state().transcript.entries.at(-1)).toMatchObject({ approval: 'waiting' });
    expect(vi.getTimerCount()).toBe(0);
    chat.pause();
  });

  test.each(['error', 'end'] as const)('a stream %s flushes history before reconnecting and overlapping reads do not repeat entries', async (end) => {
    const { chat, state, feed, cursors } = await replay(9);
    await feed([message(2)]);
    await feed([message(4)]);
    await feed(end);
    expect(cursors).toEqual([0, 4]);
    expect(vi.getTimerCount()).toBe(0);
    await feed([message(4), message(6)]);
    expect(texts(state())).toEqual(['2', '4', '6']);
    await feed([message(9)]);
    expect(state()).toMatchObject({ phase: 'ready', link: 'live', problem: null });
    chat.pause();
  });

  test('background flushes synchronously and a late read cannot update either account', async () => {
    const first = await replay(7);
    await first.feed([message(1)]);
    await first.feed([message(4)]);
    first.chat.pause();
    expect(first.state().transcript.lastSeq).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
    const second = await replay(7);
    await first.feed([message(7)]);
    await second.feed([message(7)]);
    await vi.advanceTimersByTimeAsync(10);
    expect(texts(first.state())).toEqual(['1', '4']);
    expect(texts(second.state())).toEqual(['7']);
    first.chat.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.cursors).toEqual([0, 4]);
    first.chat.pause();
    second.chat.pause();
  });
});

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

test('a call posts only recognized text and speaks its own committed reply through the chat stream', async () => {
  const { chat, client, say, state } = open('s1');
  await ready(state);
  let emit: (event: Input) => void = () => {};
  const speak = vi.fn<(text: string) => Promise<void>>(async () => {});
  const call = createCall({
    start: async () => 'ready',
    speak,
    interrupt: async () => {},
    stop: async () => {},
    addListener(_name, listener) {
      emit = listener;
      return { remove: () => { emit = () => {}; } };
    },
  }, async () => true, chat);
  try {
    await call.start();
    for (let i = 0; i < 3; i++) emit({ kind: 'level', rms: 0.08, ms: 20, playing: false });
    emit({ kind: 'text', text: 'Draft', final: false });
    expect(client.post).not.toHaveBeenCalled();
    emit({ kind: 'text', text: 'What time is it?', final: true });
    expect(client.post.mock.calls).toStrictEqual([['s1', { turnId: 'call-t1', text: 'What time is it?', selection: undefined }]]);
    say({ kind: 'assistant_message', turnId: 'elsewhere', content: [{ type: 'text', text: 'Other reply' }], model: 'm' });
    say({ kind: 'assistant_message', turnId: 'call-t1', content: [{ type: 'text', text: 'It is noon.' }], model: 'm' });
    await vi.waitFor(() => expect(texts(state())).toContain('It is noon.'));
    expect(speak).not.toHaveBeenCalled();
    say({ kind: 'turn_ended', turnId: 'call-t1', status: 'completed', reason: '' });
    await vi.waitFor(() => expect(speak).toHaveBeenCalledExactlyOnceWith('It is noon.'));
  } finally {
    call.end();
    chat.pause();
  }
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
  say({ kind: 'tool_call', tool: 'read_file', input: {}, access: 'safe', callId: 'a' });
  say({ kind: 'tool_started', callId: 'a' });
  await vi.waitFor(() => expect(state().transcript.entries.at(-1)).toMatchObject({ kind: 'call', state: 'running' }));
  cutConnection();
  say({ kind: 'tool_result', callId: 'a', status: 'ok', output: 'recovered' });
  say({ kind: 'assistant_message', content: [{ type: 'text', text: 'Still here.' }], model: 'm' });
  await vi.waitFor(() => expect(state().transcript.entries).toMatchObject([
    { kind: 'user', text: 'hi' },
    { kind: 'call', id: 'a', state: 'ok', output: 'recovered' },
    { kind: 'assistant', text: 'Still here.' },
  ]));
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

test('a chat that waits to try again reconnects at once when the computer answers again', async () => {
  const daemon = fakeDaemon();
  daemon.say({ kind: 'session_created', title: 'Old' });
  daemon.client.session.mockRejectedValueOnce(offline());
  const untilAborted = (_: number, signal: AbortSignal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
  const chat = createChat({ client: daemon.client, sessionId: 's1', unsent: createUnsent(memoryVault()), wait: untilAborted });
  chat.resume();
  await vi.waitFor(() => expect(chat.store.get().link).toBe('reconnecting'));
  chat.reconnect();
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ link: 'live', phase: 'ready' }));
});

test('a message that did not go out is still there after you leave the chat and after a restart, until it is sent', async () => {
  const vault = memoryVault();
  const daemon = fakeDaemon();
  daemon.say({ kind: 'session_created', title: 'Old' });
  const first = open('s1', daemon, createUnsent(vault));
  await ready(first.state);
  daemon.client.post.mockRejectedValueOnce(offline());
  await first.chat.send('hello');
  first.chat.pause();

  const reopened = open('s1', daemon, first.unsent);
  expect(reopened.state().outgoing).toEqual({ turnId: 't1', text: 'hello', problem: 'offline' });
  reopened.chat.pause();

  await vi.waitFor(() => expect(JSON.parse(vault.saved['skydocked.unsent'] ?? '{}')).toEqual({ s1: { turnId: 't1', text: 'hello', problem: 'offline' } }));
  const unsent = createUnsent(vault);
  await unsent.restore();
  const restarted = open('s1', daemon, unsent);
  expect(restarted.state().outgoing).toEqual({ turnId: 't1', text: 'hello', problem: 'offline' });
  await restarted.chat.retry();
  await vi.waitFor(() => expect(restarted.state().outgoing).toBeNull());
  expect(texts(restarted.state())).toEqual(['hello']);
  await vi.waitFor(() => expect(vault.saved['skydocked.unsent']).toBe('{}'));
});

test('the unsent first message of a new chat comes back in the next new chat', async () => {
  const first = open(null);
  first.client.createSession.mockRejectedValueOnce(offline());
  await first.chat.send('Plan my week');
  expect(first.unsent.store.get().byChat).toEqual({ new: { turnId: 't1', text: 'Plan my week', problem: 'offline' } });
  expect(open(null, fakeDaemon(), first.unsent).state().outgoing).toEqual({ turnId: 't1', text: 'Plan my week', problem: 'offline' });
});

test('once the new chat exists on the computer, its unsent message belongs to that conversation', async () => {
  const { chat, client, unsent } = open(null);
  client.post.mockRejectedValueOnce(offline());
  await chat.send('hello');
  expect(unsent.store.get().byChat).toEqual({ s1: { turnId: 't1', text: 'hello', problem: 'offline' } });
});

test('deleting an unsent message removes it from the phone', async () => {
  const { chat, client, unsent } = open(null);
  client.createSession.mockRejectedValueOnce(offline());
  await chat.send('hello');
  expect(chat.discard()).toBe('hello');
  expect(unsent.store.get().byChat).toEqual({});
});

test('a message that was on its way when the app closed is offered again, and goes away if it did arrive', async () => {
  const daemon = fakeDaemon();
  daemon.say({ kind: 'session_created', title: 'Old' });
  daemon.say({ kind: 'turn_started', text: 'arrived', turnId: 'a1' });
  daemon.say({ kind: 'turn_ended', turnId: 'a1', status: 'completed', reason: '' });
  const unsent = createUnsent(memoryVault());
  unsent.keep('s1', { turnId: 'a1', text: 'arrived', problem: null });
  const arrived = open('s1', daemon, unsent);
  expect(arrived.state().outgoing).toEqual({ turnId: 'a1', text: 'arrived', problem: 'It may not have reached Skydocked.' });
  await vi.waitFor(() => expect(arrived.state().outgoing).toBeNull());
  expect(unsent.store.get().byChat).toEqual({});
  arrived.chat.pause();

  unsent.keep('s1', { turnId: 'lost', text: 'lost', problem: null });
  const lost = open('s1', daemon, unsent);
  await ready(lost.state);
  expect(lost.state().outgoing).toEqual({ turnId: 'lost', text: 'lost', problem: 'It may not have reached Skydocked.' });
  await lost.chat.retry();
  expect(lost.client.post).toHaveBeenLastCalledWith('s1', expect.objectContaining({ turnId: 'lost', text: 'lost' }));
});

test('a message that the computer accepts after you left the chat is no longer kept as unsent', async () => {
  const daemon = fakeDaemon();
  daemon.say({ kind: 'session_created', title: 'Old' });
  const { chat, client, unsent } = open('s1', daemon);
  await ready(chat.store.get);
  const accepted = later<{ result: 'started' }>();
  client.post.mockReturnValueOnce(accepted.promise);
  const sending = chat.send('hello');
  expect(unsent.store.get().byChat).toEqual({ s1: { turnId: 't1', text: 'hello', problem: null } });
  chat.pause();
  accepted.settle({ result: 'started' });
  await sending;
  expect(unsent.store.get().byChat).toEqual({});
});

test('opening a new chat again while its first message is on its way shows that message, and it is sent once', async () => {
  const daemon = fakeDaemon();
  const created = later<void>();
  const create = daemon.client.createSession.getMockImplementation();
  daemon.client.createSession.mockImplementationOnce(async (title) => (await created.promise, create!(title)));
  const chats = createChats(createUnsent(memoryVault()));
  const first = chats.open({ client: daemon.client, sessionId: null });
  first.resume();
  const sending = first.send('hello');
  first.pause();
  const again = chats.open({ client: daemon.client, sessionId: null });
  expect(again).toBe(first);
  expect(again.store.get().outgoing).toMatchObject({ text: 'hello', problem: null });
  again.resume();
  created.settle();
  await sending;
  await vi.waitFor(() => expect(again.store.get().outgoing).toBeNull());
  expect(daemon.client.createSession).toHaveBeenCalledTimes(1);
  expect(chats.open({ client: daemon.client, sessionId: null })).not.toBe(first);
});

test('a chat with nothing waiting to go out opens fresh, and so does one from another connection', async () => {
  const daemon = fakeDaemon();
  daemon.client.createSession.mockRejectedValueOnce(offline());
  const chats = createChats(createUnsent(memoryVault()));
  const first = chats.open({ client: daemon.client, sessionId: null });
  expect(chats.open({ client: daemon.client, sessionId: null })).not.toBe(first);
  await first.send('hello');
  expect(chats.open({ client: daemon.client, sessionId: null })).toBe(first);
  const elsewhere = chats.open({ client: fakeDaemon().client, sessionId: null });
  expect(elsewhere).not.toBe(first);
  expect(elsewhere.store.get().outgoing).toMatchObject({ text: 'hello' });
});

test('titles are one short line', () => {
  expect(titleFrom('\n  Hello there \nmore')).toBe('Hello there');
  expect(titleFrom('## Fix **this** `file_name`')).toBe('Fix this file_name');
  expect(titleFrom('x'.repeat(200))).toHaveLength(60);
});

test('rapid sends survive delayed acknowledgments and stop only the chosen turn', async () => {
  const { client, say, state, chat, unsent } = open('s1');
  await ready(state);
  const ack = later<{ result: 'started' }>();
  client.post.mockImplementationOnce(async (_, message) => {
    say({ ...message, kind: 'turn_started' });
    return ack.promise;
  });
  const first = chat.send('Find PDFs');
  await chat.send('Start T3');
  await chat.send('Weather');
  await vi.waitFor(() => expect(state().transcript.active).toHaveLength(3));
  say({ kind: 'assistant_message', turnId: 't2', content: [{ type: 'text', text: 'Done' }], model: 'fixture' });
  say({ kind: 'turn_ended', turnId: 't2', status: 'completed', reason: '' });
  await vi.waitFor(() => expect(texts(state())).toContain('Done'));
  await chat.stop();
  expect(client.stop).not.toHaveBeenCalled();
  await chat.stop('t1');
  await vi.waitFor(() => expect(state().transcript.active?.map(item => item.turnId)).toEqual(['t3']));
  client.post.mockRejectedValueOnce(offline());
  await chat.send('Another');
  ack.settle({ result: 'started' });
  await first;
  expect(unsent.store.get().byChat.s1?.text).toBe('Another');
  chat.pause();
});

test('confirmation during a failed draft handoff cannot restore a failure row', async () => {
  const { client, say } = fakeDaemon();
  const unsent = createUnsent(memoryVault());
  const vault = memoryVault();
  const drafts = createDrafts(vault);
  const chat = createChat({ client, sessionId: 's1', drafts, unsent, newId: () => 'late' });
  client.post.mockRejectedValueOnce(offline());
  await chat.send('Hello');
  let fail!: (error: Error) => void;
  vault.write = () => new Promise<void>((_, reject) => { fail = reject; });
  chat.resume();
  const editing = chat.edit();
  say({ kind: 'turn_started', turnId: 'late', text: 'Hello' });
  await vi.waitFor(() => expect(chat.store.get().transcript.turnId).toBe('late'));
  fail(new Error('locked'));
  await editing;
  chat.pause();
  expect(chat.store.get().outgoing).toBeNull();
  expect(unsent.store.get().byChat).toEqual({});
});
