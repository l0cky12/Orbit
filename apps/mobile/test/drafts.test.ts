import { afterEach, expect, test, vi } from 'vitest';
import { DaemonError } from '../src/api/client';
import { AgentEvent } from '../src/api/schema';
import { draftStatus, unsentStatus } from '../src/chat/draft-status';
import { createRoomSend } from '../src/rooms/send';
import { createChats, pauseFor, type Chat } from '../src/state/chat';
import { createConnection, createDrafts, type Connection } from '../src/state/connection';
import { fakeFetch, json, memoryVault, randomBytes } from './helpers';

const server = 'https://cloud.example.com';
const at = '2026-12-01T10:00:00.000Z';
const offline = () => new DaemonError('unreachable', 'Cannot reach Skydocked Cloud. Check your internet connection.');
const accounts = {
  one: { account: { id: 'one', email: 'one@example.com' }, token: 'token-one' },
  two: { account: { id: 'two', email: 'two@example.com' }, token: 'token-two' },
};

afterEach(() => vi.useRealTimers());

/** Cloud that signs in `who`, and says whether the session that the phone holds is still good. */
function cloud(initial: keyof typeof accounts = 'one') {
  const state = { who: initial, good: true, glitch: false };
  const { fetch, sent } = fakeFetch(({ url }) => {
    const path = new URL(url).pathname;
    if (path === '/v1/home/login') return json(accounts[state.who]);
    if (path === '/v1/home/session') return json({ ok: true });
    if (path === '/v1/home/account') return state.good ? json({ account: accounts[state.who].account }) : json({ error: 'gone' }, 401);
    if (state.glitch) {
      state.glitch = false;
      return json({ error: 'gone' }, 401);
    }
    return json(state.good ? { sessions: [] } : { error: 'gone' }, state.good ? 200 : 401);
  });
  return { state, fetch, sent };
}

const connect = (vault = memoryVault(), fetch = cloud().fetch) => createConnection({ vault, fetch, randomBytes, draftSaveMs: 0 });

function client(sessions: Record<string, AgentEvent[]> = {}) {
  const arrived = sessions;
  return {
    session: vi.fn(async (id: string) => ({ id, title: 'T', origin: { kind: 'chat' as const }, status: 'idle' as const, lastSeq: arrived[id]?.length ?? 0 })),
    createSession: vi.fn(async (): Promise<{ id: string; title: string; origin: { kind: 'chat' }; status: 'idle'; lastSeq: number }> => ({ id: 's9', title: 'T', origin: { kind: 'chat' }, status: 'idle', lastSeq: 0 })),
    events: vi.fn(async (id: string, after: number) => (arrived[id] ?? []).filter(({ seq }) => seq > after)),
    post: vi.fn(async (...[,]: [id: string, message: { text: string; turnId: string }]) => ({ result: 'started' as const })),
    stop: vi.fn(async () => ({ result: 'stopped' as const })),
    decide: vi.fn(async (): Promise<unknown> => ({})),
    settleQuestionCard: vi.fn(async (): Promise<unknown> => ({})),
    stream: vi.fn(async function* (_id: string, _after: number, signal: AbortSignal): AsyncGenerator<AgentEvent[]> {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    }),
  };
}

const turn = (seq: number, turnId: string, text: string) => AgentEvent.parse({ seq, at, kind: 'turn_started', turnId, text });
const done = (seq: number, turnId: string) => AgentEvent.parse({ seq, at, kind: 'turn_ended', turnId, status: 'completed', reason: '' });

let counter = 0;
function openChat(connection: Connection, fake = client(), sessionId: string | null = 's1'): { chat: Chat; fake: ReturnType<typeof client> } {
  const chat = createChats(connection.unsent, connection.drafts).open({ client: fake, sessionId, newId: () => `turn-${(counter += 1)}`, wait: async () => {} });
  return { chat, fake };
}

async function signedIn(vault = memoryVault(), who: keyof typeof accounts = 'one') {
  const { state, fetch, sent } = cloud(who);
  const connection = connect(vault, fetch);
  await connection.signIn(server, accounts[who].account.email, 'pw');
  return { connection, vault, state, fetch, sent };
}

async function restart(vault: ReturnType<typeof memoryVault>, fetch: ReturnType<typeof cloud>['fetch']) {
  const connection = connect(vault, fetch);
  await connection.restore();
  return connection;
}

test('what you type is kept on the phone, comes back after a restart, and goes to Skydocked only when you send it', async () => {
  const { connection, vault, fetch, sent } = await signedIn();
  const { chat } = openChat(connection);
  chat.type('Plan the trip');
  await connection.drafts.flush();
  expect(connection.drafts.store.get()).toMatchObject({ byChat: { s1: { text: 'Plan the trip' } }, saving: 'saved' });
  expect(Object.keys(vault.saved).filter((key) => key.startsWith('skydocked.drafts'))).toHaveLength(1);
  expect(JSON.stringify(vault.saved)).not.toContain('"password"');

  sent.length = 0;
  const next = await restart(vault, fetch);
  const reopened = openChat(next);
  reopened.chat.resume();
  reopened.chat.pause();
  expect(reopened.chat.draft()).toBe('Plan the trip');
  expect(reopened.fake.post).not.toHaveBeenCalled();
  expect(reopened.fake.createSession).not.toHaveBeenCalled();
  expect(sent.map(({ url }) => new URL(url).pathname)).toEqual(['/v1/home/account']);
  await reopened.chat.send(reopened.chat.draft());
  expect(reopened.fake.post).toHaveBeenCalledOnce();
  expect(next.drafts.store.get().byChat).toEqual({});
});

test('typing waits a moment before it is written, and the phone says whether the words are saved', async () => {
  vi.useFakeTimers();
  const vault = memoryVault();
  const drafts = createDrafts(vault, '.test');
  const key = 'skydocked.drafts.test';
  drafts.keep('s1', { text: 'a' });
  drafts.keep('s1', { text: 'ab' });
  expect(drafts.store.get().saving).toBe('saving');
  expect(vault.saved[key]).toBeUndefined();
  await vi.advanceTimersByTimeAsync(400);
  expect(JSON.parse(vault.saved[key] ?? '{}')).toEqual({ s1: { text: 'ab' } });
  expect(drafts.store.get().saving).toBe('saved');

  let isLocked = true;
  const write = vault.write;
  vault.write = async (name, value) => {
    if (isLocked) throw new Error('locked');
    return write(name, value);
  };
  drafts.keep('s1', { text: 'abc' });
  await vi.advanceTimersByTimeAsync(400);
  expect(drafts.store.get()).toMatchObject({ saving: 'failed', byChat: { s1: { text: 'abc' } } });
  isLocked = false;
  await drafts.flush();
  expect(drafts.store.get().saving).toBe('saved');
  expect(JSON.parse(vault.saved[key] ?? '{}')).toEqual({ s1: { text: 'abc' } });

  drafts.keep('s1', { text: 'abcd' });
  await drafts.flush();
  expect(JSON.parse(vault.saved[key] ?? '{}')).toEqual({ s1: { text: 'abcd' } });
});

test('the line under the message box says what is true', () => {
  expect(draftStatus('saved', false)).toBeNull();
  expect(draftStatus('saved', true)).toMatch(/kept on this iPhone.*only when you tap Send/);
  expect(draftStatus('saving', true)).toMatch(/Saving/);
  expect(draftStatus('failed', true)).toMatch(/Not saved yet/);
  expect(draftStatus('failed', false)).toMatch(/Not saved yet/);
  expect(unsentStatus('saved')).toMatch(/Kept on this iPhone/);
  expect(unsentStatus('failed')).toMatch(/Could not keep/);
});

test('drafts of one account never show for another account, for another server, or for a relay', async () => {
  const vault = memoryVault();
  const { connection, state, fetch } = await signedIn(vault);
  connection.drafts.keep('s1', { text: 'for one' });
  connection.drafts.keep('new', { text: 'new for one' });
  await connection.drafts.flush();
  await connection.endSession();

  state.who = 'two';
  await connection.signIn(server, 'two@example.com', 'pw');
  expect(connection.drafts.store.get().byChat).toEqual({});
  connection.drafts.keep('s1', { text: 'for two' });
  await connection.drafts.flush();
  await connection.endSession();

  await connection.connect({ ok: true, url: 'http://100.101.102.103:7718', token: 'relay-token', tookMs: 1, version: undefined });
  expect(connection.drafts.store.get().byChat).toEqual({});
  expect(JSON.stringify(vault.saved)).not.toContain('relay-token-draft');
  await connection.forget();

  state.who = 'one';
  await connection.signIn(server, 'one@example.com', 'pw');
  // Signing out of a relay or of another account removed nothing of account one, because only a sign out of one's own removes it.
  expect(connection.drafts.store.get().byChat).toEqual({ s1: { text: 'for one' }, new: { text: 'new for one' } });
  await connection.endSession();

  const other = connect(vault, fetch);
  await other.signIn('https://other.example.com', 'one@example.com', 'pw');
  expect(other.drafts.store.get().byChat).toEqual({});
});

test('signing out on purpose deletes the drafts and the unsent messages, and a draft written while it happens stays gone', async () => {
  const { connection, vault } = await signedIn();
  connection.drafts.keep('s1', { text: 'secret plan' });
  connection.unsent.keep('s1', { turnId: 't', text: 'unsent plan', problem: 'offline' });
  const old = connection.drafts;
  await connection.forget();
  old.keep('s1', { text: 'late' });
  await old.flush();
  expect(vault.saved).toEqual({});
  expect(connection.drafts.store.get().byChat).toEqual({});
});

test('a message that failed offline stays after a restart as not sent, is never sent by itself, and sends once with the same id', async () => {
  const { connection, vault, fetch } = await signedIn();
  const first = openChat(connection);
  first.fake.post.mockRejectedValueOnce(offline());
  first.chat.type('Book the flight');
  await first.chat.send('Book the flight');
  expect(first.chat.store.get().outgoing).toMatchObject({ text: 'Book the flight', problem: expect.stringContaining('Cannot reach') });
  expect(connection.drafts.store.get().byChat).toEqual({});
  await connection.unsent.flush();

  const next = await restart(vault, fetch);
  const second = openChat(next);
  second.chat.resume();
  second.chat.pause();
  expect(second.chat.store.get().outgoing).toMatchObject({ text: 'Book the flight', turnId: first.chat.store.get().outgoing?.turnId });
  expect(second.fake.post).not.toHaveBeenCalled();
  await second.chat.retry();
  await second.chat.retry();
  expect(second.fake.post).toHaveBeenCalledOnce();
  expect(second.fake.post.mock.calls[0]?.[1].turnId).toBe(first.fake.post.mock.calls[0]?.[1].turnId);
});

test('you can change a message that did not send, and the changed text is checked against Skydocked before it goes, and goes once', async () => {
  const { connection, vault, fetch } = await signedIn();
  const first = openChat(connection);
  first.fake.post.mockRejectedValueOnce(offline());
  await first.chat.send('Book the flght');
  const failedTurn = first.chat.store.get().outgoing?.turnId ?? '';
  expect(await first.chat.edit()).toBe('Book the flght');
  expect(first.chat.store.get().outgoing).toBeNull();
  expect(connection.unsent.store.get().byChat).toEqual({});
  expect(connection.drafts.store.get().byChat).toEqual({ s1: { text: 'Book the flght', replaces: failedTurn } });

  first.chat.type('Book the flight');
  await connection.drafts.flush();
  const next = await restart(vault, fetch);
  const second = openChat(next);
  expect(second.chat.draft()).toBe('Book the flight');
  const taps = [second.chat.send(second.chat.draft()), second.chat.send(second.chat.draft())];
  await Promise.all(taps);
  expect(second.fake.events).toHaveBeenCalled();
  expect(second.fake.post).toHaveBeenCalledOnce();
  expect(second.fake.post.mock.calls[0]?.[1]).toMatchObject({ text: 'Book the flight' });
  expect(second.fake.post.mock.calls[0]?.[1].turnId).not.toBe(failedTurn);
  expect(next.drafts.store.get().byChat).toEqual({});
});

test('an edited message is not sent when the earlier version had reached Skydocked, and the text stays for you to decide', async () => {
  const { connection } = await signedIn();
  const first = openChat(connection);
  first.fake.post.mockRejectedValueOnce(offline());
  await first.chat.send('Book the flght');
  const failedTurn = first.chat.store.get().outgoing?.turnId ?? '';
  await first.chat.edit();
  first.chat.type('Book the flight');

  const arrived = openChat(connection, client({ s1: [turn(1, failedTurn, 'Book the flght'), done(2, failedTurn)] }));
  await arrived.chat.send('Book the flight');
  expect(arrived.fake.post).not.toHaveBeenCalled();
  expect(arrived.chat.store.get().problem).toMatch(/already reached Skydocked/);
  expect(arrived.chat.store.get().transcript.entries).toMatchObject([{ kind: 'user', text: 'Book the flght' }]);
  expect(arrived.chat.draft()).toBe('Book the flight');
  expect(connection.drafts.store.get().byChat.s1).toEqual({ text: 'Book the flight' });
  await arrived.chat.send('Book the flight');
  expect(arrived.fake.post).toHaveBeenCalledOnce();
});

test('an edited message waits while Skydocked cannot be asked, and nothing is lost', async () => {
  const { connection } = await signedIn();
  const first = openChat(connection);
  first.fake.post.mockRejectedValueOnce(offline());
  await first.chat.send('Book the flght');
  await first.chat.edit();
  first.chat.type('Book the flight');

  const second = openChat(connection);
  second.fake.events.mockRejectedValueOnce(offline());
  await second.chat.send('Book the flight');
  expect(second.fake.post).not.toHaveBeenCalled();
  expect(second.chat.store.get().problem).toMatch(/cannot check/);
  expect(second.chat.draft()).toBe('Book the flight');
  expect(connection.drafts.store.get().byChat.s1?.replaces).toBeDefined();
  await second.chat.send('Book the flight');
  expect(second.fake.post).toHaveBeenCalledOnce();
});

test('the text of a message that is both unsent and a draft, after a crash between the two writes, is one message', async () => {
  const vault = memoryVault();
  const connection = connect(vault);
  connection.unsent.keep('s1', { turnId: 'earlier', draftId: 'origin', text: 'Pay the bill', problem: 'offline' });
  connection.drafts.keep('s1', { id: 'origin', text: 'Pay the bill' });
  await Promise.all([connection.unsent.flush(), connection.drafts.flush()]);
  const { chat } = openChat(connection);
  expect(chat.store.get().outgoing).toMatchObject({ turnId: 'earlier' });
  expect(chat.draft()).toBe('');
});

test('a new chat keeps its draft under the new-chat name until it has a conversation', async () => {
  const { connection } = await signedIn();
  const { chat, fake } = openChat(connection, client(), null);
  chat.type('Start something');
  expect(connection.drafts.store.get().byChat).toEqual({ new: { text: 'Start something' } });
  fake.post.mockRejectedValueOnce(offline());
  await chat.send('Start something');
  expect(connection.drafts.store.get().byChat).toEqual({});
  expect(connection.unsent.store.get().byChat).toMatchObject({ s9: { text: 'Start something' } });
  chat.type('And one more thing');
  expect(connection.drafts.store.get().byChat).toEqual({ s9: { text: 'And one more thing' } });
});

test('a room message keeps its text and its id across a restart, so that a message that arrived is not sent twice', async () => {
  const { connection, vault, fetch } = await signedIn();
  const postToRoom = vi.fn(async (...[,,]: [room: string, text: string, id: string]): Promise<never> => {
    throw offline();
  });
  const first = createRoomSend({ client: { postToRoom }, roomId: 'r1', newId: () => 'message-1', drafts: connection.drafts });
  first.type('Hello team');
  expect(await first.send()).toBe(false);
  await connection.drafts.flush();

  const next = await restart(vault, fetch);
  const second = createRoomSend({ client: { postToRoom: postToRoom.mockResolvedValueOnce({ id: 'message-1' } as never) }, roomId: 'r1', newId: () => 'message-2', drafts: next.drafts });
  expect(second.store.get()).toMatchObject({ text: 'Hello team', id: 'message-1' });
  expect(postToRoom).toHaveBeenCalledTimes(1);
  expect(await second.send()).toBe(true);
  expect(postToRoom.mock.calls.map(([, , id]) => id)).toEqual(['message-1', 'message-1']);
  expect(next.drafts.store.get().byChat).toEqual({});
});

test('a session that Cloud ended signs you out without deleting anything, and the same account gets its drafts back', async () => {
  const { connection, vault, state } = await signedIn();
  const { chat } = openChat(connection);
  chat.type('Unfinished thought');
  const current = connection.store.get().current;
  if (current.status !== 'connected') throw new Error('not connected');
  state.good = false;
  await expect(current.client.sessions()).rejects.toMatchObject({ problem: 'refused', status: 401 });
  await vi.waitFor(() => expect(connection.store.get()).toMatchObject({ current: { status: 'none' }, ended: true }));
  expect(vault.saved['skydocked.connection']).toBeUndefined();
  expect(JSON.stringify(vault.saved)).not.toContain('token-one');
  expect(Object.keys(vault.saved).some((key) => key.startsWith('skydocked.drafts'))).toBe(true);

  state.good = true;
  await connection.signIn(server, 'one@example.com', 'pw');
  expect(connection.store.get().ended).toBe(false);
  expect(connection.drafts.store.get().byChat).toEqual({ s1: { text: 'Unfinished thought' } });
});

test('one 401 from a session that is still good does not sign you out', async () => {
  const { connection, state, sent } = await signedIn();
  const current = connection.store.get().current;
  if (current.status !== 'connected') throw new Error('not connected');
  state.glitch = true;
  await expect(current.client.sessions()).rejects.toMatchObject({ status: 401 });
  await vi.waitFor(() => expect(sent.some(({ url }) => url.endsWith('/v1/home/account'))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(connection.store.get()).toMatchObject({ current: { status: 'connected' }, ended: false });
});

test('a saved session that Cloud has ended is explained, and keeps the drafts for the next sign-in', async () => {
  const { connection, vault, state, fetch } = await signedIn();
  connection.drafts.keep('s1', { text: 'Kept for later' });
  await connection.drafts.flush();
  state.good = false;
  const next = await restart(vault, fetch);
  expect(next.store.get()).toMatchObject({ current: { status: 'none' }, ended: true });
  expect(next.drafts.store.get().byChat).toEqual({});
  state.good = true;
  await next.signIn(server, 'one@example.com', 'pw');
  expect(next.drafts.store.get().byChat).toEqual({ s1: { text: 'Kept for later' } });
});

test('a message that does not come from the message box, such as one from Siri, leaves what you are typing alone', async () => {
  const { connection } = await signedIn();
  const { chat, fake } = openChat(connection);
  chat.type('Half of a thought');
  await chat.send('Asked through a shortcut');
  expect(fake.post).toHaveBeenCalledOnce();
  expect(chat.draft()).toBe('Half of a thought');
  expect(fake.events).not.toHaveBeenCalled();
});

test.each(['a', 'b', 'c'])('a failed draft read merges changes to %s without overwriting other chats', async key => {
  for (const damaged of [7, null, { text: 7 }]) {
    const saved = { a: { text: 'A' }, b: { text: 'B' } };
    const vault = memoryVault({ 'skydocked.drafts': JSON.stringify({ ...saved, damaged }) });
    const drafts = createDrafts(vault);
    vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error('locked'));
    await drafts.restore();
    expect(drafts.store.get().saving).toBe('failed');
    drafts.keep(key, { text: 'C' });
    await drafts.flush();
    const expected = { ...saved, [key]: { text: 'C' } };
    expect(drafts.store.get().byChat).toEqual(expected);
    expect(JSON.parse(vault.saved['skydocked.drafts']!)).toEqual({ ...expected, damaged });
  }
});

test('a failed outbox write stops the post and leaves the draft on disk', async () => {
  const { connection, vault, fetch } = await signedIn();
  const { chat, fake } = openChat(connection);
  const write = vault.write;
  vault.write = async (key, value) => {
    if (key.startsWith('skydocked.unsent')) throw new Error('outbox unavailable');
    await write(key, value);
  };
  chat.type('Keep me');
  await chat.send('Keep me');
  expect(fake.post).not.toHaveBeenCalled();
  await connection.drafts.flush();
  const next = await restart(vault, fetch);
  expect(openChat(next).chat.draft()).toBe('Keep me');
  expect(next.unsent.store.get().byChat).toEqual({});
});

test.each(['Second', 'First', '続き 🐋'])('a new draft (%s) and the original message survive a delayed outbox failure', async newer => {
  const { connection, vault, fetch } = await signedIn();
  const { chat, fake } = openChat(connection);
  const write = vault.write;
  let fail!: (error: Error) => void;
  vault.write = async (key, value) => {
    if (key.startsWith('skydocked.unsent')) {
      await new Promise<void>((_, reject) => { fail = reject; });
    }
    await write(key, value);
  };
  chat.type('First');
  const sending = chat.send('First');
  await vi.waitFor(() => expect(fail).toBeDefined());
  chat.type(newer);
  await connection.drafts.flush();
  vault.write = write;
  fail(new Error('locked'));
  await sending;
  await connection.unsent.flush();
  expect(fake.post).not.toHaveBeenCalled();
  const reopened = openChat(await restart(vault, fetch)).chat;
  expect(reopened.draft()).toBe(newer);
  expect(reopened.store.get().outgoing).toMatchObject({ text: 'First', problem: expect.any(String) });
});

test('a second chat queuing a write does not cancel an in-flight outbox handoff', async () => {
  const { connection, vault } = await signedIn();
  const { chat, fake } = openChat(connection);
  const write = vault.write;
  let release!: () => void;
  vault.write = async (key, value) => {
    if (key.startsWith('skydocked.unsent')) {
      vault.write = write;
      await new Promise<void>(resolve => { release = resolve; });
    }
    await write(key, value);
  };
  chat.type('First');
  const sending = chat.send('First');
  await vi.waitFor(() => expect(release).toBeDefined());
  connection.unsent.keep('s2', { turnId: 'second', text: 'Second', problem: 'offline' });
  release();
  await sending;
  await connection.unsent.flush();
  expect(fake.post).toHaveBeenCalledOnce();
  expect(chat.draft()).toBe('');
  expect(connection.unsent.store.get().byChat.s2?.text).toBe('Second');
});

test.each([
  { edits: ['A'], remaining: '' },
  { edits: ['B'], remaining: 'B' },
  { edits: ['🪐', 'A'], remaining: 'A' },
])('a completed room send clears only its own draft after $edits', async ({ edits, remaining }) => {
  const drafts = createDrafts(memoryVault(), '', 0);
  const open = () => createRoomSend({ client: { postToRoom: async () => ({ result: 'started' }) }, roomId: 'r', drafts });
  const first = open();
  first.type('A');
  const sending = first.send();
  const second = open();
  for (const text of edits) second.type(text);
  await sending;
  expect(open().store.get().text).toBe(remaining);
});

test.each([false, true])('editing a failed reply checks earlier delivery and keeps its target (new quote %s)', async (changeQuote) => {
  const { connection } = await signedIn();
  const { chat, fake } = openChat(connection);
  chat.reply('e1', 'Quote');
  chat.type(chat.draft() + 'Answer');
  fake.post.mockRejectedValueOnce(offline());
  await chat.send(chat.draft());
  await chat.edit();
  expect(connection.drafts.store.get().byChat.s1?.replyTo).toBe('e1');
  if (changeQuote) chat.reply('e2', 'Other');
  await chat.send(chat.draft());
  expect(fake.events).toHaveBeenCalledOnce();
  expect(fake.post.mock.calls[1]?.[1]).toMatchObject({ replyTo: changeQuote ? 'e2' : 'e1' });
});

test('choosing Reply after editing a delivered message still checks the lost acknowledgement', async () => {
  const sessions: Record<string, AgentEvent[]> = {};
  const { chat, fake } = openChat(connect(), client(sessions));
  fake.post.mockRejectedValueOnce(offline());
  chat.type('Yes');
  await chat.send(chat.draft());
  const id = fake.post.mock.calls[0]![1].turnId;
  sessions.s1 = [turn(1, id, 'Yes'), done(2, id)];
  await chat.edit();
  chat.reply('e2', 'Other');
  await chat.send(chat.draft());
  expect(chat.store.get().problem).toContain('already reached');
  expect(fake.post).toHaveBeenCalledOnce();
});

test.each([undefined, 'older'])('a retry preserves an independent matching draft (original id %s)', async draftId => {
  const connection = connect();
  connection.unsent.keep('s1', { draftId, turnId: 't1', text: 'Yes', problem: 'offline' });
  connection.drafts.keep('s1', { text: 'Yes', id: 'newer' });
  const { chat } = openChat(connection);
  expect(chat.draft()).toBe('Yes');
  await chat.retry();
  expect(chat.draft()).toBe('Yes');
});

test('a reply needs a body and a separator, and removing the quote makes the text independent', async () => {
  const { chat, fake } = openChat(connect());
  chat.reply('e1', 'Quote');
  expect(chat.canSubmit(chat.draft())).toBe(false);
  chat.type('> Quote\nAnswer');
  expect(chat.canSubmit(chat.draft())).toBe(false);
  await chat.send(chat.draft());
  expect(fake.post).not.toHaveBeenCalled();
  chat.type('> Quote\n\nAnswer');
  expect(chat.canSubmit(chat.draft())).toBe(true);
  chat.type('Answer');
  await chat.send(chat.draft());
  expect(fake.post.mock.calls[0]?.[1]).not.toHaveProperty('replyTo');
});

test('retry delays release abort listeners after timeout and abort', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const add = vi.spyOn(controller.signal, 'addEventListener');
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  for (let i = 0; i < 10; ++i) {
    const wait = pauseFor(100, controller.signal);
    await vi.advanceTimersByTimeAsync(100);
    await wait;
  }
  const last = pauseFor(100, controller.signal);
  controller.abort();
  await last;
  await pauseFor(100, controller.signal);
  expect(add).toHaveBeenCalledTimes(11);
  expect(remove.mock.calls).toEqual(add.mock.calls);
  expect(vi.getTimerCount()).toBe(0);
});
