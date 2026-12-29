import { describe, expect, test } from 'vitest';
import { DaemonClient, DaemonError, isUnsupported } from '../src/api/client';
import { AgentEvent } from '../src/api/schema';
import { itemsOf } from '../src/backup/events';
import { actionsOf, resendTextOf } from '../src/chat/message-actions';
import { describeCall } from '../src/lib/calls';
import { pillsOf, lookOf } from '../src/rooms/pills';
import { callOf, chipOf, previewOf, tintIndex, withMention, workingText } from '../src/rooms/room';
import { Agents, RoomReply, Rooms, Subagents, type Subagent } from '../src/rooms/schema';
import { createRoomSend } from '../src/rooms/send';
import { canCreate, toggled } from '../src/rooms/new-room';
import { addEvents, emptyTranscript } from '../src/state/transcript';
import { fakeFetch, json, randomBytes } from './helpers';

const at = '2026-01-01T00:00:00.000Z';
const clientWith = (reply: Parameters<typeof fakeFetch>[0]) => {
  const { fetch, sent } = fakeFetch(reply);
  return { client: new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch, randomBytes }), sent };
};

const member = { id: 'marlow', name: 'Marlow', sessionId: 's1', status: 'idle', future: 1 };
const message = { seq: 1, id: 'm1', kind: 'user', authorId: null, authorName: 'You', text: 'hi', at, chainId: 'x' };
const worker = { id: 'w1', title: 'Research', status: 'running', sessionId: 's9', result: '', createdAt: at, finishedAt: null, activity: 'Using write_file', approvals: [], extra: true };
const view = { id: 'r1', title: 'Trip', createdAt: at, members: [member], lastMessage: message, messages: [message], approvals: [], subagents: [worker], newField: 1 };

describe('schemas', () => {
  test('shows routing as stoppable work even before a Bot starts', () => {
    const { room } = RoomReply.parse({ room: { ...view, routing: true } });
    expect(chipOf(room)?.text).toBe('Working');
    expect(workingText(room)).toBe('Choosing who should respond…');
  });

  test('read the daemon answers and ignore fields they do not know', () => {
    expect(Agents.parse({ agents: [{ id: 'a', name: 'A', sessionId: 's', more: 1 }] }).agents).toHaveLength(1);
    expect(Rooms.parse({ rooms: [view] }).rooms[0]?.members[0]).toEqual({ id: 'marlow', name: 'Marlow', sessionId: 's1', status: 'idle' });
    expect(RoomReply.parse({ room: view }).room.subagents[0]?.title).toBe('Research');
  });

  test('turn a kind or a status that is new into a safe one', () => {
    const room = RoomReply.parse({ room: { ...view, messages: [{ ...message, kind: 'poll' }], members: [{ ...member, status: 'dreaming' }] } }).room;
    expect(room.messages[0]?.kind).toBe('note');
    expect(room.members[0]?.status).toBe('idle');
    expect(Subagents.parse({ subagents: [{ ...worker, status: 'paused' }] }).subagents[0]?.status).toBe('stopped');
  });

  test('read the cards that wait, and leave out one of a kind that is new', () => {
    const question = { kind: 'question', sessionId: 's1', callId: 'c1', questions: [{ id: 'way', prompt: 'Which way?', options: [{ id: 'train', label: 'Train' }] }] };
    const draft = { kind: 'draft', sessionId: 's1', callId: 'c2', draftId: 'd1' };
    const { room } = RoomReply.parse({ room: { ...view, cards: [question, { kind: 'poll' }, draft], subagents: [{ ...worker, cards: [draft] }] } });
    expect(room.cards).toMatchObject([question, draft]);
    expect(room.subagents[0]?.cards).toEqual([draft]);
  });

  test('accept a room view of an older daemon without workers or approvals', () => {
    const { approvals: _a, subagents: _s, ...older } = view;
    expect(RoomReply.parse({ room: older }).room).toMatchObject({ approvals: [], cards: [], subagents: [] });
  });
});

describe('client', () => {
  test('calls the room routes with the right bodies', async () => {
    const { client, sent } = clientWith(({ url, method }) => {
      if (url.endsWith('/messages')) return json({ result: 'posted' }, 202);
      if (url.endsWith('/stop') && url.includes('subagents')) return json({ subagent: { ...worker, status: 'stopped' } });
      if (method === 'DELETE' || url.endsWith('/stop')) return json({ ok: true });
      if (url.endsWith('/v1/agents')) return json({ agents: [{ id: 'a', name: 'A', sessionId: 's' }] });
      if (url.includes('subagents')) return json({ subagents: [worker] });
      return json(method === 'GET' && url.endsWith('/v1/rooms') ? { rooms: [view] } : { room: view }, method === 'POST' ? 201 : 200);
    });
    await client.agents();
    await client.rooms();
    await client.room('r/1');
    await client.createRoom('Trip', ['a', 'b']);
    await client.postToRoom('r1', 'hello', 'id-1');
    await client.stopRoom('r1');
    await client.removeRoom('r1');
    await client.subagents('s 1');
    expect((await client.stopSubagent('w1')).status).toBe('stopped');
    expect(sent.map(({ method, url, body }) => [method, url.replace('http://box:7718', ''), body])).toEqual([
      ['GET', '/v1/agents', undefined],
      ['GET', '/v1/rooms', undefined],
      ['GET', '/v1/rooms/r%2F1', undefined],
      ['POST', '/v1/rooms', { title: 'Trip', members: ['a', 'b'] }],
      ['POST', '/v1/rooms/r1/messages', { text: 'hello', id: 'id-1' }],
      ['POST', '/v1/rooms/r1/stop', {}],
      ['DELETE', '/v1/rooms/r1', undefined],
      ['GET', '/v1/subagents?session=s%201', undefined],
      ['POST', '/v1/subagents/w1/stop', {}],
    ]);
  });

  test('an older daemon says that the endpoint is missing', async () => {
    const { client } = clientWith(() => json({ error: 'there is no such endpoint' }, 404));
    const failure = await client.rooms().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DaemonError);
    expect(isUnsupported(failure)).toBe(true);
  });
});

describe('sending to a room', () => {
  const failing = (fails: number) => {
    let left = fails;
    const ids: string[] = [];
    const send = createRoomSend({
      client: {
        postToRoom: async (_room: string, _text: string, id: string) => {
          ids.push(id);
          if (left-- > 0) throw new DaemonError('unreachable', 'Cannot reach Skydocked.');
          return { result: 'posted' };
        },
      },
      roomId: 'r1',
      newId: () => `id-${ids.length + 1}`,
    });
    return { send, ids };
  };

  test('a failed send keeps the text, and the retry keeps the message id', async () => {
    const { send, ids } = failing(1);
    send.type('  hello @Pip ');
    expect(await send.send()).toBe(false);
    expect(send.store.get()).toMatchObject({ text: '  hello @Pip ', problem: 'Cannot reach Skydocked.', isSending: false });
    expect(await send.send()).toBe(true);
    expect(ids).toEqual(['id-1', 'id-1']);
    expect(send.store.get()).toMatchObject({ text: '', id: null, problem: null });
  });

  test('a changed text is a new message', async () => {
    const { send, ids } = failing(1);
    send.type('one');
    await send.send();
    send.type('one two');
    await send.send();
    expect(ids).toEqual(['id-1', 'id-2']);
  });

  test('sends nothing for blank text, or while a send is on its way', async () => {
    const { send, ids } = failing(0);
    send.type('   ');
    expect(await send.send()).toBe(false);
    send.type('hi');
    await Promise.all([send.send(), send.send()]);
    expect(ids).toHaveLength(1);
  });

  test('keeps what was typed while the send was on its way', async () => {
    const { send } = failing(0);
    send.type('first');
    const sending = send.send();
    send.type('first and more');
    await sending;
    expect(send.store.get()).toMatchObject({ text: 'first and more', id: null });
  });

  test('a mention goes after the text with one space', () => {
    expect(withMention('', 'Pip Two')).toBe('@Pip Two ');
    expect(withMention('hi', 'Pip')).toBe('hi @Pip ');
    expect(withMention('hi ', 'Pip')).toBe('hi @Pip ');
    const { send } = failing(0);
    send.type('ask');
    send.mention('Pip');
    expect(send.store.get().text).toBe('ask @Pip ');
  });
});

describe('what the room shows', () => {
  const members = (...statuses: ('idle' | 'running' | 'waiting_approval')[]) => statuses.map((status, index) => ({ id: `b${index}`, name: `Bot${index}`, sessionId: `s${index}`, status }));

  test('names the Bots that work, and what needs the user', () => {
    expect(workingText({ members: members('idle', 'idle'), approvals: [] })).toBeNull();
    expect(workingText({ members: members('idle', 'running'), approvals: [] })).toBe('Bot1 is working');
    expect(workingText({ members: members('running', 'running'), approvals: [] })).toBe('Bot0 and Bot1 are working');
    expect(workingText({ members: members('running', 'running', 'running', 'running'), approvals: [] })).toBe('Bot0, Bot1 and 2 more are working');
    expect(workingText({ members: members('running', 'waiting_approval'), approvals: [] })).toBe('Waiting for your approval');
    expect(chipOf({ members: members('running', 'waiting_approval') })).toEqual({ text: 'Needs you', tone: 'warn' });
    expect(chipOf({ members: members('running') })).toEqual({ text: 'Working', tone: 'accent' });
    expect(chipOf({ members: members('idle') })).toBeNull();
    expect(chipOf({ members: members('idle').map((one) => ({ ...one, asks: true })) })).toEqual({ text: 'Needs you', tone: 'warn' });
  });

  test('keeps the preview to one short line and the tint stable', () => {
    expect(previewOf('one\n\n  two   three')).toBe('one two three');
    expect(previewOf('x'.repeat(500))).toHaveLength(120);
    expect(tintIndex('marlow', 4)).toBe(tintIndex('marlow', 4));
    expect(new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((key) => tintIndex(key, 4))).size).toBeGreaterThan(1);
  });

  test('an approval of a Bot looks like an approval in a chat', () => {
    expect(callOf({ sessionId: 's', callId: 'c1', tool: 'write_file', input: { path: 'a.md' }, reason: 'changes a file' })).toMatchObject({ id: 'c1', title: 'Write a.md', state: 'needs_approval', reason: 'changes a file' });
  });

  test('needs two Bots and a title, and at most 20 Bots', () => {
    expect(canCreate('Trip', ['a'])).toBe(false);
    expect(canCreate('  ', ['a', 'b'])).toBe(false);
    expect(canCreate('Trip', ['a', 'b'])).toBe(true);
    expect(toggled(['a', 'b'], 'a')).toEqual(['b']);
    const full = Array.from({ length: 20 }, (_, index) => `b${index}`);
    expect(toggled(full, 'extra')).toBe(full);
  });
});

describe('worker pills', () => {
  const now = Date.parse('2026-01-01T01:00:00.000Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const make = (id: string, status: Subagent['status'], finishedAt: string | null, approvals: Subagent['approvals'] = []): Subagent => ({ ...Subagents.parse({ subagents: [worker] }).subagents[0]!, id, status, finishedAt, approvals });

  test('shows the running workers first, then those that ended in the last five minutes', () => {
    const workers = [make('old', 'completed', ago(5 * 60_000 + 1)), make('done', 'completed', ago(60_000)), make('run', 'running', null), make('bad', 'failed', ago(5 * 60_000)), make('odd', 'stopped', 'not a date')];
    expect(pillsOf(workers, now).map(({ id }) => id)).toEqual(['run', 'done', 'bad']);
    const asking = { ...make('ask', 'completed', '2020-01-01T00:00:00.000Z'), cards: [{ kind: 'draft' as const, sessionId: 's', callId: 'c', draftId: 'd' }] };
    expect(pillsOf([asking], now)).toEqual([asking]);
    expect(lookOf(asking).text).toBe('Needs you');
  });

  test('tells the states apart without colour', () => {
    const approvals = [{ sessionId: 's', callId: 'c', tool: 'write_file', input: {}, reason: '' }];
    const looks = [lookOf(make('a', 'running', null)), lookOf(make('b', 'running', null, approvals)), lookOf(make('c', 'completed', at)), lookOf(make('d', 'failed', at)), lookOf(make('e', 'stopped', at))];
    expect(looks.map(({ text }) => text)).toEqual(['Working', 'Needs you', 'Done', 'Failed', 'Stopped']);
    expect(new Set(looks.slice(2).map(({ icon }) => icon)).size).toBe(3);
  });
});

describe('a turn that the user did not write', () => {
  const stamp = (bodies: Record<string, unknown>[]) => bodies.map((body, index) => AgentEvent.parse({ turnId: `t${index}`, at, ...body, seq: index + 1 }));
  const events = stamp([
    { kind: 'session_created', title: 'Chat', origin: { kind: 'chat' } },
    { kind: 'turn_started', text: 'plan the trip' },
    { kind: 'assistant_message', content: [{ type: 'text', text: 'ok' }], model: 'm' },
    { kind: 'turn_ended', status: 'completed', reason: '' },
    { kind: 'turn_started', text: 'Marlow says hi', from: { kind: 'teammate', id: 'marlow', name: 'Marlow', future: 1 } },
    { kind: 'turn_ended', status: 'completed', reason: '' },
    { kind: 'turn_started', text: 'The worker "Research" ended', from: { kind: 'subagent', id: 'w1', title: 'Research', status: 'completed' } },
    { kind: 'turn_started', text: 'from the future', from: { kind: 'robot' } },
  ]);
  const transcript = addEvents(emptyTranscript, events);

  test('shows a teammate by name and a worker as a quiet note', () => {
    expect(transcript.entries.map(({ kind }) => kind)).toEqual(['user', 'assistant', 'teammate', 'note', 'teammate']);
    expect(transcript.entries[2]).toMatchObject({ name: 'Marlow', text: 'Marlow says hi' });
    expect(transcript.entries[3]).toMatchObject({ text: 'Worker finished: Research', tone: 'quiet' });
    expect(transcript.entries[4]).toMatchObject({ name: 'Another source' });
  });

  test('reads from leniently', () => {
    const odd = stamp([{ kind: 'turn_started', text: 'x', from: { kind: 'teammate' } }, { kind: 'turn_started', text: 'y', from: 'bad' }, { kind: 'turn_started', text: 'z', from: null }]);
    expect(addEvents(emptyTranscript, odd).entries.map(({ kind }) => kind)).toEqual(['teammate', 'teammate', 'user']);
    expect(addEvents(emptyTranscript, odd).entries[0]).toMatchObject({ name: 'A teammate' });
  });

  test('offers no resend for them', () => {
    const state = { phase: 'ready' as const, outgoing: null, transcript };
    for (const entry of transcript.entries.slice(2)) {
      expect(actionsOf(state, entry.id).filter(({ kind }) => kind === 'send')).toEqual([]);
      expect(resendTextOf(state, entry.id)).toBeNull();
    }
    const [first] = transcript.entries;
    expect(actionsOf(state, first?.id ?? '').map(({ label }) => label)).toContain('Send again');
  });

  test('a backup keeps a teammate as a Bot and a worker as a note', () => {
    expect(itemsOf(events).map((item) => [item.kind, 'from' in item ? item.from : undefined, 'author' in item ? item.author : undefined])).toEqual([
      ['text', 'user', undefined],
      ['text', 'bot', undefined],
      ['text', 'bot', 'Marlow'],
      ['note', undefined, undefined],
      ['text', 'bot', 'Another source'],
    ]);
  });

  test('has readable titles for the tools of teammates and workers', () => {
    expect(describeCall('spawn_subagent', { title: 'Research', task: 'x' }).title).toBe('Start a worker: Research');
    expect(describeCall('send_to_agent', { to: 'Pip', message: 'x' }).title).toBe('Message Pip');
    for (const tool of ['list_teammates', 'read_transcript', 'check_subagent', 'message_subagent', 'stop_subagent']) expect(describeCall(tool, {}).title).not.toMatch(/^Use /);
  });
});
