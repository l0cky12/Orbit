import { it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { decisionIndex } from '../src/decision-index.js';
import type { EventBody } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { initHome } from '../src/home/account.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { Cast, enlist, quietRoom, readRoom } from './cast.js';
import { closeLater, makeHome, Session, startInProcess } from './helpers.js';

const questionInput = { questions: [{ id: 'choice', prompt: 'Private question', options: [{ id: 'yes', label: 'Yes' }] }] };

it('backfills old, valid questions once, and settles one whose call id is a secret now', ({ expect }) => {
  const secrets = new Secrets({ KEY: 'a-private-call-id' });
  const db = closeLater(openDatabase(':memory:'));
  const add = db.prepare("INSERT INTO events(session_id, kind, body, created_at) VALUES ('chat', ?, ?, '2001-01-01T00:00:00.000Z')");
  const append = (event: EventBody) => Number(add.run(event.kind, JSON.stringify(event)).lastInsertRowid);
  const turnId = 'original';
  append({ kind: 'session_created', title: 'Test', origin: { kind: 'chat' } });
  append({ kind: 'turn_started', text: 'Private', context: '', turnId });
  const question = (callId: string, input: unknown) => {
    append({ kind: 'tool_call', callId, turnId, tool: 'ask_question', input, access: 'safe' });
    return append({ kind: 'tool_result', callId, turnId, status: 'ok', output: 'Private result' });
  };
  const revision = question('valid', questionInput);
  question('bad', { questions: [] });
  question('closed', questionInput);
  question('a-private-call-id', questionInput);
  append({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
  append({ kind: 'turn_started', text: '', context: '', turnId: 'later', card: { callId: 'closed', state: 'dismissed' } });
  append({ kind: 'turn_ended', turnId: 'later', status: 'completed', reason: '' });

  const { pending } = decisionIndex(db, secrets);
  expect(pending()).toMatchObject([{ callId: 'valid', revision, openedAt: '2001-01-01T00:00:00.000Z' }, { callId: 'a-private-call-id' }]);
  append({ kind: 'turn_started', text: '', context: '', turnId: 'answer', card: { callId: '[redacted:KEY]', state: 'dismissed' } });
  expect(pending()).toMatchObject([{ callId: 'valid' }]);
  db.exec("DROP TRIGGER events_no_delete; DELETE FROM events WHERE session_id = 'chat'");
  expect(pending()).toEqual([]);
});

it('replays the same decisions at every restart point, including calls still waiting for a result', ({ expect }) => {
  const secrets = new Secrets({ KEY: 'private-call-id' });
  const turnId = 'first';
  const history: EventBody[] = [
    { kind: 'turn_started', turnId, text: '', context: '' },
    { kind: 'tool_call', turnId, callId: 'write', tool: 'write_file', input: {}, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId, callId: 'write', reason: 'Write a file' },
    { kind: 'approval_decided', turnId, callId: 'write', decision: 'deny', note: '' },
    { kind: 'tool_result', turnId, callId: 'write', status: 'denied', output: 'Declined' },
    { kind: 'tool_call', turnId, callId: 'private-call-id', tool: 'ask_question', input: questionInput, access: 'safe' },
    { kind: 'tool_result', turnId, callId: 'private-call-id', status: 'ok', output: 'Question' },
    { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
    { kind: 'turn_started', turnId: 'next', text: '', context: '', card: { callId: '[redacted:KEY]', state: 'dismissed' } },
    { kind: 'tool_call', turnId: 'next', callId: 'open', tool: 'ask_question', input: questionInput, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId: 'next', callId: 'open', reason: 'Ask' },
    { kind: 'approval_decided', turnId: 'next', callId: 'open', decision: 'approve', note: '' },
    { kind: 'tool_result', turnId: 'next', callId: 'open', status: 'ok', output: 'Question' },
    { kind: 'turn_ended', turnId: 'next', status: 'cancelled', reason: 'Stopped' },
    { kind: 'turn_started', turnId: 'failed', text: '', context: '' },
    { kind: 'tool_call', turnId: 'failed', callId: 'broken', tool: 'ask_question', input: questionInput, access: 'safe' },
    { kind: 'tool_result', turnId: 'failed', callId: 'broken', status: 'error', output: 'Failed' },
    { kind: 'turn_ended', turnId: 'failed', status: 'completed', reason: '' },
    { kind: 'turn_started', turnId: 'offline', text: '', context: '', voiceCall: 'offline' },
    { kind: 'tool_call', turnId: 'offline', callId: 'blocked', tool: 'write_file', input: {}, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId: 'offline', callId: 'blocked', reason: 'Write a file' },
  ];
  const replay = (cut: number) => {
    const db = openDatabase(':memory:');
    try {
      const insert = db.prepare("INSERT INTO events(session_id, kind, body, created_at) VALUES ('chat', ?, ?, '2026-01-01T00:00:00Z')");
      const append = (event: EventBody) => insert.run(event.kind, JSON.stringify(event));
      history.slice(0, cut).forEach(append);
      const index = decisionIndex(db, secrets);
      const result = [index.pending()];
      for (const event of history.slice(cut)) {
        append(event);
        result.push(index.pending());
      }
      return result;
    } finally {
      db.close();
    }
  };
  const live = replay(0);
  expect(live.map((items) => items.length)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  for (let cut = 1; cut <= history.length; cut++) expect(replay(cut)).toEqual(live.slice(cut));
});

it('keeps the open question of a room when the workspace moves to Skydocked Home', async ({ expect }) => {
  const source = await startInProcess(makeHome(), new Cast(() => ({ tool: 'ask_question', input: questionInput })));
  const bots = await enlist(source.api, 'Pip', 'Quill');
  const { room } = await source.api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Review', members: ['bot-pip', 'bot-quill'] });
  await source.api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Pip please ask' });
  await quietRoom(source.api, room.id);
  const [asked] = (await readRoom(source.api, room.id)).cards;
  expect(asked).toMatchObject({ kind: 'question', questions: questionInput.questions });

  const [email, password] = ['owner@example.net', 'pending cards test password'];
  const destination = makeHome();
  const { account } = await initHome(destination.path, email, password, 0);
  const { daemon, api } = await startInProcess(destination);
  const server = daemon.homeUrl!;
  const { token } = await (await fetch(`${server}/v1/home/login`, { method: 'POST', body: JSON.stringify({ email, password }) })).json() as { token: string };
  await source.api.call('POST', '/v1/home/move', {
    accountId: account.id, server, token, botByRoutine: {},
    bots: Object.keys(bots).map((name) => ({ id: `bot-${name.toLowerCase()}`, name, instructions: `You are ${name}.`, selection: null, profile: null })),
    byBot: Object.fromEntries(Object.entries(bots).map(([name, { id }]) => [`bot-${name.toLowerCase()}`, id])),
  });
  expect((await readRoom(api, room.id)).cards).toEqual([asked]);
  await api.call('POST', `/v1/sessions/${asked!.sessionId}/question-cards/${asked!.callId}`, { state: 'dismissed' });
  expect((await readRoom(api, room.id)).cards).toEqual([]);
});

it.for([
  [{ state: 'answered', answers: [{ questionId: 'choice', optionIds: ['yes'] }] }, 'You asked: "Private question"\nI picked: "Yes"'],
  [{ state: 'dismissed' }, 'I dismissed your card without an answer.\nYou asked: "Private question"'],
] as const)('resumes a stopped turn with a question card settled as %j', async ([settlement, message], { expect }) => {
  class AskAndWrite extends FakeProvider {
    override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
      const reply = await super.complete(request, signal);
      if (this.requests.length > 1) return reply;
      return { ...reply, stopReason: 'tool_use', content: [
        { type: 'tool_use', id: 'ask', name: 'ask_question', input: questionInput },
        { type: 'tool_use', id: 'write', name: 'write_file', input: { path: 'test.txt', content: 'Private contents' } },
      ] };
    }
  }
  const provider = new AskAndWrite();
  const { api } = await startInProcess(makeHome(), provider);
  const chat = await Session.create(api);
  expect((await chat.send('hello')).status).toBe('waiting_approval');
  await api.stopTurn(chat.id);
  const path = `/v1/sessions/${chat.id}/question-cards`;
  expect(await api.call('GET', path)).toMatchObject({ cards: [{ callId: 'ask', state: 'pending' }] });
  const resumed = provider.requests.length;
  expect(await api.call('POST', `${path}/ask`, settlement)).toMatchObject({ result: 'settled' });
  expect((await chat.settled()).lastTurn?.status).toBe('completed');
  expect(await api.call('GET', path)).toMatchObject({ cards: [{ callId: 'ask', ...settlement }] });
  const block = provider.requests[resumed]?.messages.at(-1)?.content.at(-1);
  expect(block?.type === 'text' && block.text.split('</context>\n\n')[1]).toBe(message);
});
