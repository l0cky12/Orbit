import { join } from 'node:path';
import { it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { DraftCard } from '../src/cards/draft-send/cards.js';
import type { QuestionCard } from '../src/cards/question/card.js';
import { openDatabase } from '../src/db.js';
import { decisionIndex } from '../src/decision-index.js';
import { EventLog, type EventBody } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { initHome } from '../src/home/account.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { Cast, enlist, quietRoom } from './cast.js';
import { call, closeLater, makeHome, Session, startInProcess } from './helpers.js';

const email = 'owner@example.net';
const password = 'decision inbox test password';

type Decision = {
  kind: 'approval' | 'question' | 'draft';
  source: { sessionId: string; callId: string; draftId?: string };
  revision: number;
};

type Reader = Pick<ApiClient, 'call'>;

function homeDevice(url: string, token: string): Reader {
  return {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const response = await fetch(url + path, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`Home ${path} returned ${response.status}`);
      return (await response.json()) as T;
    },
  };
}

const counts = (api: Reader) => api.call('GET', '/v1/decision-counts');
const inbox = async (api: Reader) => (await api.call<{ decisions: Decision[] }>('GET', '/v1/decisions')).decisions;

async function signIn(url: string) {
  const response = await fetch(`${url}/v1/home/login`, { method: 'POST', body: JSON.stringify({ email, password }) });
  if (!response.ok) throw new Error(`Home login failed: ${response.status}`);
  return (await response.json()) as { token: string };
}

it('finds all three decisions after 100 newer chats, and reconciles existing Home actions across restarts', async ({ expect }) => {
  const profile = makeHome();
  await initHome(profile.path, email, password, 0);
  const first = await startInProcess(profile);
  const approval = await Session.create(first.api);
  const question = await Session.create(first.api);
  const draft = await Session.create(first.api);
  const filename = 'private-filename.txt';
  const prompt = 'Private question body';
  const channel = '#private-channel';
  const body = 'Private Slack draft body';

  const waiting = await approval.send(call('write_file', { path: filename, content: 'private file contents' }));
  const asked = await question.send(call('ask_question', { questions: [{ id: 'choice', prompt, options: [{ id: 'one', label: 'Private option' }] }] }));
  const drafted = await draft.send(call('draft_external_message', { slack: { target: channel, body } }));
  expect(waiting.status).toBe('waiting_approval');
  expect(asked.status).toBe('idle');
  expect(drafted.status).toBe('idle');

  for (let index = 0; index < 100; index++) await Session.create(first.api);
  const recent = await first.api.call<{ sessions: { id: string }[] }>('GET', '/v1/sessions');
  expect(recent.sessions).toHaveLength(50);
  expect(recent.sessions.some(({ id }) => [approval.id, question.id, draft.id].includes(id))).toBe(false);

  await first.daemon.stop();
  const { daemon, api } = await startInProcess(profile);
  const url = daemon.homeUrl!;
  const { token } = await signIn(url);
  const device = homeDevice(url, token);
  for (const path of ['/v1/decisions', '/v1/decision-counts']) {
    expect((await fetch(url + path)).status).toBe(401);
    expect((await fetch(url + path, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
  }
  const initial = await inbox(device);
  expect(initial).toHaveLength(3);
  expect(await counts(device)).toEqual({ counts: [] });
  expect(await inbox(api)).toEqual(initial);
  const summary = JSON.stringify(initial);
  for (const privateText of [filename, 'private file contents', prompt, 'Private option', channel, body, token]) expect(summary).not.toContain(privateText);
  for (const item of initial) expect(item).toMatchObject({ bot: { name: expect.any(String) }, openedAt: expect.any(String), reason: expect.any(String), revision: expect.any(Number) });

  const secondProfile = makeHome();
  await initHome(secondProfile.path, email, password, 0);
  const other = await startInProcess(secondProfile);
  const otherUrl = other.daemon.homeUrl!;
  expect((await fetch(`${otherUrl}/v1/decisions`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  const otherDevice = homeDevice(otherUrl, (await signIn(otherUrl)).token);
  expect(await inbox(otherDevice)).toEqual([]);

  const approvalRef = initial.find(({ kind }) => kind === 'approval')!;
  expect(approvalRef.source).toEqual({ sessionId: approval.id, callId: waiting.approvals[0]!.callId });
  const originalApproval = await device.call<Awaited<ReturnType<Session['view']>>>('GET', `/v1/sessions/${approvalRef.source.sessionId}`);
  expect(originalApproval.approvals[0]).toMatchObject({ callId: approvalRef.source.callId, tool: 'write_file' });
  const deny = () => device.call('POST', `/v1/sessions/${approvalRef.source.sessionId}/approvals/${approvalRef.source.callId}`, { decision: 'deny' });
  expect(await deny()).toEqual({ result: 'decided' });
  expect(await deny()).toEqual({ result: 'already_decided' });
  expect(await inbox(api)).toHaveLength(2);

  const questionRef = initial.find(({ kind }) => kind === 'question')!;
  expect(questionRef.source.sessionId).toBe(question.id);
  const questionPath = `/v1/sessions/${questionRef.source.sessionId}/question-cards`;
  expect(await device.call<{ cards: QuestionCard[] }>('GET', questionPath)).toMatchObject({ cards: [{ callId: questionRef.source.callId, state: 'pending' }] });
  const dismiss = () => device.call('POST', `${questionPath}/${questionRef.source.callId}`, { state: 'dismissed' });
  expect(await dismiss()).toMatchObject({ result: 'settled' });
  expect(await dismiss()).toMatchObject({ result: 'already_settled' });
  expect(await inbox(api)).toHaveLength(1);
  await new Session(api, question.id).settled();

  const draftRef = initial.find(({ kind }) => kind === 'draft')!;
  expect(draftRef.source.sessionId).toBe(draft.id);
  const { events } = await device.call<{ events: unknown[] }>('GET', `/v1/sessions/${draftRef.source.sessionId}/events`);
  expect(events).toContainEqual(expect.objectContaining({ kind: 'tool_result', callId: draftRef.source.callId, output: expect.stringContaining(draftRef.source.draftId!) }));
  const draftPath = `/v1/draft-cards/${draftRef.source.draftId}`;
  expect(await device.call<{ card: DraftCard }>('GET', draftPath)).toMatchObject({ card: { state: 'pending', revision: draftRef.revision, draft: { body } } });
  await device.call('PATCH', draftPath, { changes: { body: 'Edited on this device' } });
  expect(await inbox(api)).toEqual([{ ...draftRef, revision: draftRef.revision + 1 }]);
  const discard = () => device.call('POST', `${draftPath}/discard`, {});
  expect(await discard()).toMatchObject({ card: { state: 'discarded', revision: draftRef.revision + 2, sentAt: null } });
  expect(await discard()).toMatchObject({ card: { state: 'discarded', revision: draftRef.revision + 2, sentAt: null } });
  expect(await inbox(api)).toEqual([]);
  expect(profile.read(filename)).toBeNull();

  await daemon.stop();
  const again = await startInProcess(profile);
  expect(await inbox(again.api)).toEqual([]);
});

it('hides decisions from a removed Bot even if its ID is reused for a new chat', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const bot = { id: 'editor', name: 'Editor', instructions: '', selection: null, profile: null };
  const profile = '/v1/home/profile';
  const save = (revision: number, bots: (typeof bot)[]) => api.call<{ byBot: Record<string, string> }>('PUT', profile, { revision, bots });
  const { byBot } = await save(0, [bot]);
  const original = new Session(api, byBot.editor!);
  await original.send(call('ask_question', { questions: [{ id: 'choice', prompt: 'Keep the original?', options: [{ id: 'yes', label: 'Yes' }] }] }));
  await original.send(call('draft_external_message', { slack: { target: '#fixture', body: 'Unsent original' } }));
  expect(await inbox(api)).toMatchObject([
    { kind: 'question', bot: { id: 'editor', name: 'Editor' }, source: { sessionId: original.id } },
    { kind: 'draft', bot: { id: 'editor', name: 'Editor' }, source: { sessionId: original.id } },
  ]);

  expect(await counts(api)).toEqual({ counts: [{ botId: 'editor', count: 2 }] });
  await save(1, []);
  expect(await counts(api)).toEqual({ counts: [] });
  expect(await inbox(api)).toEqual([]);
  const replacement = await save(2, [bot]);
  expect(replacement.byBot.editor).not.toBe(original.id);
  expect(await inbox(api)).toEqual([]);
});

const questionInput = { questions: [{ id: 'choice', prompt: 'Private question', options: [{ id: 'yes', label: 'Yes' }] }] };
const ask = call('ask_question', questionInput);
const write = call('write_file', { path: 'test.txt', content: 'Private contents' });
const bot = { id: 'writer', name: 'Writer', instructions: '', selection: null, profile: null };

it('groups completed runs by routine, leaves archived Bots to the client, and removes stopped and deleted work', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const profile = '/v1/home/profile';
  const { byBot } = await api.call<{ byBot: { writer: string } }>('PUT', profile, { revision: 0, bots: [bot] });
  const chat = new Session(api, byBot.writer);
  await chat.send(ask);
  const create = (prompt: string) => api.call<{ id: string }>('POST', '/v1/routines', {
    title: 'Test', prompt, botId: bot.id, schedule: { kind: 'interval', everySeconds: 3600 },
  });
  const run = (id: string) => api.call<{ sessionId: string; id: string }>('POST', `/v1/routines/${id}/run`);
  const routine = await create(ask);
  for (let i = 0; i < 2; i++) {
    const { sessionId } = await run(routine.id);
    expect((await new Session(api, sessionId).settled()).lastTurn?.status).toBe('completed');
  }
  expect(await counts(api)).toEqual({ counts: [{ botId: bot.id, count: 1 }, { routineId: routine.id, count: 2 }] });
  expect(await inbox(api)).toMatchObject([
    { kind: 'question', bot: { id: bot.id } },
    { kind: 'question', routineId: routine.id }, { kind: 'question', routineId: routine.id },
  ]);
  const hidden = { shape: 'bean', color: 'purple', about: '', language: 'English', voice: { name: 'Alice', speed: 1 }, tasks: [], suggestions: [], hidden: true };
  await api.call('PUT', profile, { revision: 1, bots: [{ ...bot, profile: hidden }] });
  expect(await counts(api)).toEqual({ counts: [{ botId: bot.id, count: 1 }, { routineId: routine.id, count: 2 }] });
  expect(await inbox(api)).toHaveLength(3);
  await api.call('PUT', profile, { revision: 2, bots: [bot] });
  await api.call('DELETE', `/v1/routines/${routine.id}`);
  expect(await inbox(api)).toHaveLength(1);
  const other = await create(write);
  const pending = await run(other.id);
  expect((await new Session(api, pending.sessionId).settled()).status).toBe('waiting_approval');
  expect(await counts(api)).toEqual({ counts: [{ botId: bot.id, count: 1 }, { routineId: other.id, count: 1 }] });
  await api.stopTurn(pending.sessionId, pending.id);
  expect(await counts(api)).toEqual({ counts: [{ botId: bot.id, count: 1 }] });
  expect(await inbox(api)).toHaveLength(1);
});

it('indexes a Home move in the destination transaction and settles imported cards', async ({ expect }) => {
  const source = await startInProcess(makeHome());
  const chat = await Session.create(source.api);
  await chat.send(ask);
  const destination = makeHome();
  const { account } = await initHome(destination.path, email, password, 0);
  const { daemon, api } = await startInProcess(destination);
  const server = daemon.homeUrl!;
  const { token } = await signIn(server);
  await source.api.call('POST', '/v1/home/move', {
    accountId: account.id, server, token, bots: [bot], byBot: { writer: chat.id }, botByRoutine: {},
  });
  const [item] = await inbox(api);
  expect(item).toMatchObject({ kind: 'question', source: { sessionId: chat.id } });
  expect(await counts(api)).toEqual({ counts: [{ botId: bot.id, count: 1 }] });
  await api.call('POST', `/v1/sessions/${chat.id}/question-cards/${item!.source.callId}`, { state: 'dismissed' });
  expect(await counts(api)).toEqual({ counts: [] });
});

it('labels uncertain delivery without returning either draft body', async ({ expect }) => {
  const home = makeHome();
  const first = await startInProcess(home);
  const chat = await Session.create(first.api);
  await chat.send(call('draft_external_message', { gmail: { to: ['kim@example.net'], subject: 'Private', body: 'Private email' } }));
  await chat.send(call('draft_external_message', { slack: { target: '#private', body: 'Private Slack' } }));
  expect(await inbox(first.api)).toMatchObject([{ reason: 'Review a message draft' }, { reason: 'Review a message draft' }]);
  await first.daemon.stop();
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  db.exec("UPDATE draft_cards SET state = 'sending'");
  db.close();
  const { api } = await startInProcess(home);
  const drafts = await inbox(api);
  expect(drafts).toMatchObject([{ reason: 'Check Sent in Gmail' }, { reason: 'Check delivery in Slack' }]);
  expect(JSON.stringify(drafts)).not.toMatch(/Private|kim@example.net|#private/);
});

it('backfills old, valid questions once and reads only pending pointers after restart', async ({ expect }) => {
  const secret = 'a-private-call-id';
  const home = makeHome({}, { KEY: secret });
  const path = join(home.path, 'agentd.sqlite');
  const before = openDatabase(path);
  const add = before.prepare("INSERT INTO events(session_id, kind, body, created_at) VALUES ('chat', ?, ?, '2001-01-01T00:00:00.000Z')");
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
  question(secret, questionInput);
  append({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
  append({ kind: 'turn_started', text: '', context: '', turnId: 'later', card: { callId: 'closed', state: 'dismissed' } });
  append({ kind: 'turn_ended', turnId: 'later', status: 'completed', reason: '' });
  before.close();

  const { api } = await startInProcess(home);
  const read = vi.spyOn(EventLog.prototype, 'read');
  const cards = vi.spyOn(EventLog.prototype, 'readForQuestionCards');
  const open = vi.spyOn(EventLog.prototype, 'sessionsWithOpenTurn');
  try {
    const items = await inbox(api);
    expect(items).toMatchObject([
      { source: { callId: 'valid' }, revision, openedAt: '2001-01-01T00:00:00.000Z' },
      { source: { callId: '[redacted:KEY]' } },
    ]);
    expect(await counts(api)).toEqual({ counts: [] });
    expect(open).not.toHaveBeenCalled();
    expect(cards).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    cards.mockRestore();
    open.mockRestore();
  }
  await api.call('POST', '/v1/sessions/chat/question-cards/' + encodeURIComponent('[redacted:KEY]'), { state: 'dismissed' });
  await new Session(api, 'chat').settled();
  expect(await inbox(api)).toMatchObject([{ source: { callId: 'valid' } }]);
  const db = closeLater(openDatabase(path));
  db.exec("DROP TRIGGER events_no_delete; DELETE FROM events WHERE session_id = 'chat'");
  expect(await inbox(api)).toEqual([]);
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
      const snapshot = () => ({ items: index.pending(), counts: index.counts() });
      const result = [snapshot()];
      for (const event of history.slice(cut)) {
        append(event);
        result.push(snapshot());
      }
      return result;
    } finally {
      db.close();
    }
  };
  const live = replay(0);
  expect(live.map(({ items }) => items.length)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  for (let cut = 1; cut <= history.length; cut++) expect(replay(cut)).toEqual(live.slice(cut));
});

it('keeps a room question only while its seat belongs to the Bot', async ({ expect }) => {
  const { api } = await startInProcess(makeHome(), new Cast(() => ({ tool: 'ask_question', input: questionInput })));
  await enlist(api, 'Pip', 'Quill');
  const { room } = await api.call<{ room: { id: string } }>('POST', '/v1/rooms', { title: 'Review', members: ['bot-pip', 'bot-quill'] });
  await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Pip please ask' });
  await quietRoom(api, room.id);
  expect(await inbox(api)).toMatchObject([{ kind: 'question', bot: { id: 'bot-pip' } }]);
  expect(await counts(api)).toEqual({ counts: [{ botId: 'bot-pip', count: 1 }] });
  await api.call('DELETE', `/v1/rooms/${room.id}`);
  expect(await inbox(api)).toEqual([]);
  expect(await counts(api)).toEqual({ counts: [] });
});

it('keeps a question that can still be answered after its turn is stopped', async ({ expect }) => {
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
  const { api } = await startInProcess(makeHome(), new AskAndWrite());
  const chat = await Session.create(api);
  expect((await chat.send('hello')).status).toBe('waiting_approval');
  expect((await inbox(api)).map(({ kind }) => kind).sort()).toEqual(['approval', 'question']);
  await api.stopTurn(chat.id);
  expect(await inbox(api)).toMatchObject([{ kind: 'question', source: { sessionId: chat.id, callId: 'ask' } }]);
  await api.call('POST', `/v1/sessions/${chat.id}/question-cards/ask`, { state: 'dismissed' });
  await chat.settled();
  expect(await inbox(api)).toEqual([]);
});
