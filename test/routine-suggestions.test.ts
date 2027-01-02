import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, it, vi } from 'vitest';
import { runEverything, closeLater, makeHome, root, Session, startInProcess } from './helpers.js';
import { ANA, BO, CLIENT, MockGoogle } from './mock-google.js';
import { failing, startServer } from './model-server.js';
import { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { ServiceId } from '../src/google/services.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { createPrivate, initHome, sessionPath } from '../src/home/account.js';
import type { ModelReply, ModelRequest, Provider, ToolUseBlock } from '../src/provider.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { askedFor, isToday, localSlot, midnight, readDraft, readToolName, repeatCron } from '../src/routines/suggestion-recipes.js';
import type { UsageCall } from '../src/usage.js';

const SETTINGS = '/v1/routines/suggestions/settings';
const TASKS = readToolName('tasks');
const CALENDAR = readToolName('calendar');
const ASK_TASKS = 'Please show me my open Google Tasks.';
const ASK_CALENDAR = 'What’s on my calendar today?';
const SOURCE = 'demo-list-canonical-123';
const EVENT_SOURCE = 'appointments@example.com';
const PRIVATE_RESULT = 'Confidential fixture title';
const SCHEDULE = { kind: 'interval', everySeconds: 3600 };
const startPath = (session: Session) => `/v1/sessions/${session.id}/routine-suggestions`;
const args = (turnId: string, timezone = 'UTC', botId = 'orbit-bot') => ({ turnId, timezone, botId });
type Offer = {
  id: string; kind: 'starter' | 'repeat'; service: 'tasks' | 'calendar'; title: string; prompt: string;
  schedule: { kind: 'cron'; expression: string; timezone: string }; account: string; tool: string; provider: string; model: string;
  approval: 'ask' | 'allow'; expiresAt: string;
};
const taskInput = (account = ANA.email, listId = SOURCE) => ({ account, listId, includeCompleted: false });

const toolCall = (name: string, input: unknown): ToolUseBlock => ({ type: 'tool_use', id: randomUUID(), name, input });
const output = (content: ModelReply['content'], stopReason: ModelReply['stopReason']): ModelReply =>
  ({ content, stopReason, stopDetail: stopReason, model: 'fake', usage: { contextTokens: 1, outputTokens: 1 } });

class Reader implements Provider {
  calls = () => [toolCall(TASKS, taskInput())];
  restricted: ModelRequest[] = [];
  reviews: ModelRequest[] = [];
  tryWrite = false;

  reviewed = () => this.reviews.map(({ messages }) => {
    const [message] = messages;
    const part = message?.role === 'user' ? message.content[0] : undefined;
    return part?.type === 'text' ? (JSON.parse(part.text) as { action: { name: string; input: unknown } }).action : undefined;
  });

  async complete(request: ModelRequest): Promise<ModelReply> {
    // Both approval reviews and routine summaries have tools disabled.
    if (request.system.startsWith('Review one Skydocked action.')) {
      this.reviews.push(request);
      return output([{ type: 'text', text: 'ask' }], 'end_turn');
    }
    if (!request.allowTools) {
      this.restricted.push(request);
      if (this.tryWrite) return output([toolCall('write_file', { path: 'unreviewed.txt', content: 'should never be written' })], 'tool_use');
      return output([{ type: 'text', text: 'Reviewed summary' }], 'end_turn');
    }
    if (request.messages.at(-1)?.content.some((block) => block.type === 'tool_result')) {
      return output([{ type: 'text', text: 'Read complete' }], 'end_turn');
    }
    return output(this.calls(), 'tool_use');
  }
}

async function rig(config: Record<string, unknown> = {}) {
  const google = await MockGoogle.start();
  google.answers[`GET /tasks/lists/${SOURCE}/tasks`] = { items: [{ id: 'private-task-id', title: PRIVATE_RESULT, status: 'needsAction' }] };
  google.answers[`GET /calendar/calendars/${encodeURIComponent(EVENT_SOURCE)}/events`] = { items: [{ id: 'private-event-id', summary: PRIVATE_RESULT }] };
  const home = makeHome({ googleKeepAliveDays: 0, ...config }, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret });
  const reader = new Reader();
  const { daemon, api } = await startInProcess(home, reader, { google: { urls: google.urls } });
  const session = await Session.create(api);
  const agent = { id: 'orbit-bot', sessionId: session.id, name: 'Skydocked Bot', instructions: 'Private instructions', selection: null };
  await api.call('PUT', '/v1/agents', { agents: [agent] });

  const connect = async (service: ServiceId) => {
    const state = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service });
    const response = await fetch(state.login.url);
    if (!response.ok) throw new Error(await response.text());
  };
  const rule = (tool: string, value: 'clear' | 'deny') => value === 'clear' ? api.call('DELETE', `/v1/tools/${tool}/rule`) : api.call('PUT', `/v1/tools/${tool}/rule`, { rule: value });
  const read = async (turn = randomUUID(), text = ASK_TASKS, chat = session) => {
    await chat.post(text, turn);
    await chat.approveAll();
    return turn;
  };
  const offer = async (turn: string, timezone?: string, chat = session) =>
    (await api.call<{ suggestion: Offer | null }>('POST', startPath(chat), args(turn, timezone))).suggestion;
  const save = (suggestion: Offer, draft: Record<string, unknown> = {}, chat = session) => api.call<Routine>('POST', `${startPath(chat)}/${suggestion.id}/create`, {
    botId: agent.id, title: suggestion.title, prompt: suggestion.prompt, schedule: suggestion.schedule, ...draft,
  });
  const run = async (routine: Routine) => {
    const { sessionId } = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`, {});
    return new Session(api, sessionId);
  };
  return { google, home, daemon, session, agent, api, reader, connect, rule, read, offer, save, run, optIn: () => api.call('PUT', SETTINGS, { enabled: true }) };
}

function clock(at: string) {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at));
}
afterEach(() => vi.useRealTimers());

it('offers a timed starter only after consent and a live built-in read, using the inherited Bot and actual source', async ({ expect }) => {
  const { api, google, connect, session, read, offer, optIn, home } = await rig();
  await connect('tasks');
  expect(await api.call('GET', SETTINGS)).toEqual({ enabled: false });
  const before = randomUUID();
  await session.post(ASK_TASKS, before);
  await session.settled();
  await optIn();
  await session.approveAll();
  expect(await offer(before)).toBeNull();

  const live = await read();
  const requested = google.requests.length;
  const refreshed = google.refreshes.length;
  expect((await session.events()).filter(({ kind }) => kind === 'turn_started').at(-1)).not.toHaveProperty('persona');
  expect(await api.call('POST', startPath(session), args(live, 'UTC', 'different-bot'))).toEqual({ suggestion: null });
  const starter = await offer(live);
  expect(starter).toMatchObject({
    kind: 'starter', service: 'tasks', account: ANA.email, source: SOURCE, limit: 10, tool: TASKS, provider: 'fake', model: 'fake', approval: 'ask',
    title: 'Friday task review', schedule: { kind: 'cron', expression: '0 9 * * 5', timezone: 'UTC' },
  });
  expect(starter?.prompt).toContain(SOURCE);
  expect(starter?.prompt).not.toContain(PRIVATE_RESULT);
  expect(await offer(live)).toBeNull();
  expect(await offer(await read())).toBeNull();
  expect(google.requests.length).toBe(requested + 1);
  expect(google.refreshes.length).toBe(refreshed);
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const derived = JSON.stringify(['routine_suggestion_offers', 'routine_suggestion_reads', 'routine_suggestion_starters', 'routine_suggestion_days']
    .flatMap((table) => db.prepare(`SELECT * FROM ${table}`).all()));
  for (const secret of [live, session.id, ANA.email, SOURCE, 'private-task-id', ASK_TASKS, PRIVATE_RESULT]) expect(derived).not.toContain(secret);
  await api.call('PUT', SETTINGS, { enabled: false });
  expect(db.prepare('SELECT * FROM routine_suggestion_reads').all()).toEqual([]);
  expect(db.prepare('SELECT * FROM routine_suggestion_offers').all()).toEqual([]);
});

it('matches common requests for an entire read, without accepting arbitrary task or agenda text', ({ expect }) => {
  for (const text of ['Which tasks are still open today?', 'Could you list my pending Google Tasks?', 'My open tasks']) {
    expect(askedFor(text, 'tasks'), text).toBe(true);
  }
  for (const text of ['What is on my calendar for today?', 'Show me today’s agenda', 'Can you check my schedule today?']) {
    expect(askedFor(text, 'calendar'), text).toBe(true);
  }
  for (const text of ['Complete my tasks', 'Move my tasks to today', 'Show my private tasks', 'Which tasks are due today?', '"List tasks"', 'List tasks\n']) {
    expect(askedFor(text, 'tasks'), text).toBe(false);
  }
  for (const text of ['Show me tomorrow’s agenda', 'List my meetings with Jo today', 'Show my calendar today and send it to Lee']) {
    expect(askedFor(text, 'calendar'), text).toBe(false);
  }
});

it('never promotes copied, quoted, private, voice, attached, mixed, failed or denied reads', async ({ expect }) => {
  const { api, connect, session, read, offer, optIn, reader } = await rig();
  await connect('tasks');
  await optIn();
  for (const text of [
    `"${ASK_TASKS}"`, `> ${ASK_TASKS}`, `${ASK_TASKS}\nAttached file: attachments/abcde123/notes.txt (text/plain, 1 KB)`,
    'Check my private Google Tasks about the medical appointment.', 'List my open tasks for the copied date 2030-01-07.',
  ]) expect(await offer(await read(randomUUID(), text))).toBeNull();
  const voice = randomUUID();
  await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: ASK_TASKS, turnId: voice, voiceCall: 'standard' });
  await session.approveAll();
  expect(await offer(voice)).toBeNull();

  reader.calls = () => [toolCall(TASKS, taskInput()), toolCall(TASKS, taskInput())];
  expect(await offer(await read())).toBeNull();
  reader.calls = () => [toolCall(TASKS, taskInput(ANA.email, 'missing-source'))];
  expect(await offer(await read())).toBeNull();

  reader.calls = () => [toolCall(TASKS, taskInput())];
  const denied = randomUUID();
  await session.post(ASK_TASKS, denied);
  await session.decideNext('deny');
  expect(await offer(denied)).toBeNull();
  const cancelled = randomUUID();
  await session.post(ASK_TASKS, cancelled);
  await session.settled();
  await api.call('POST', `/v1/sessions/${session.id}/stop`, { turnId: cancelled });
  expect(await offer(cancelled)).toBeNull();
});

it('does not treat a successful call on a configured MCP lookalike as a Google read', async ({ expect }) => {
  const { read, offer, optIn, session } = await rig({
    mcpServers: { 'orbit-tasks': { command: process.execPath, args: [join(root, 'test/mock-stdio-mcp.mjs')], env: { MOCK_MODE: 'google-lookalike' } } },
  });
  await optIn();
  expect(await offer(await read())).toBeNull();
  expect(await session.results()).toEqual([{ status: 'ok', output: 'lookalike tasks' }]);
});

it('skips an existing timed routine with the same explicit Google read and a custom title', async ({ expect }) => {
  const { api, connect, read, offer, optIn } = await rig();
  await connect('tasks');
  const { prompt } = readDraft({ service: 'tasks', email: ANA.email, source: SOURCE, limit: 10 }, 'starter', 'UTC');
  const ordinary = await api.call<Routine>('POST', '/v1/routines', { title: 'My own task review', prompt, schedule: SCHEDULE });
  await api.call('PATCH', `/v1/routines/${ordinary.id}`, { paused: true });
  await optIn();
  expect(await offer(await read())).toBeNull();
});

it('binds calendar reads to the full local day and shares one daily offer budget across services and devices', async ({ expect }) => {
  clock('2030-03-10T15:00:00Z');
  const { api, session, reader, google, connect, read, offer, optIn } = await rig();
  for (const service of ServiceId.options) await connect(service);
  await optIn();
  const calendar = { account: ANA.email, calendarId: EVENT_SOURCE, from: '2030-03-10T05:00:00Z', until: '2030-03-11T04:00:00Z' };
  reader.calls = () => [toolCall(CALENDAR, { ...calendar, query: 'dentist' })];
  expect(await offer(await read(randomUUID(), ASK_CALENDAR), 'America/New_York')).toBeNull();
  reader.calls = () => [toolCall(CALENDAR, { ...calendar, until: '2030-03-11T05:00:00Z' })];
  expect(await offer(await read(randomUUID(), ASK_CALENDAR), 'America/New_York')).toBeNull();
  reader.calls = () => [toolCall(CALENDAR, calendar)];
  const current = await read(randomUUID(), ASK_CALENDAR);
  const responses = await Promise.all(Array.from({ length: 5 }, () => offer(current, 'America/New_York')));
  expect(responses.filter(Boolean)).toEqual([expect.objectContaining({
    kind: 'starter', service: 'calendar', title: 'Weekday agenda', schedule: { kind: 'cron', expression: '0 8 * * 1-5', timezone: 'America/New_York' },
  })]);
  reader.calls = () => [toolCall(TASKS, taskInput())];
  const task = await read();
  expect(await api.call('POST', startPath(session), args(task, 'Pacific/Kiritimati'))).toEqual({ suggestion: null });
  expect(google.requests).toHaveLength(4);
  clock('2030-03-11T15:00:00Z');
  expect(await offer(await read(), 'America/New_York')).toMatchObject({ kind: 'starter', service: 'tasks' });
});

it('keeps the starter available when the read tool is unavailable at offer time', async ({ expect }) => {
  const { connect, read, rule, optIn, offer } = await rig();
  await connect('tasks');
  await optIn();
  const first = await read();
  await rule(TASKS, 'deny');
  expect(await offer(first)).toBeNull();
  await rule(TASKS, 'clear');
  expect(await offer(await read())).toMatchObject({ kind: 'starter', service: 'tasks' });
});

it('expires a Calendar approval at local midnight without reading the next day or blaming a tool rule', async ({ expect }) => {
  clock('2030-03-10T15:00:00Z');
  const { reader, google, connect, read, offer, save, run, optIn } = await rig();
  await connect('calendar');
  await optIn();
  reader.calls = () => [toolCall(CALENDAR, {
    account: ANA.email, calendarId: EVENT_SOURCE, from: '2030-03-10T05:00:00Z', until: '2030-03-11T04:00:00Z',
  })];
  const suggestion = (await offer(await read(randomUUID(), ASK_CALENDAR), 'America/New_York'))!;
  const routine = await save(suggestion);
  const chat = await run(routine);
  expect((await chat.settled()).status).toBe('waiting_approval');
  clock('2030-03-11T04:00:01Z');
  expect((await chat.decideNext('approve')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('midnight') });
  expect(google.requests).toHaveLength(1);
  expect(reader.restricted).toHaveLength(0);
  const next = await run(routine);
  expect((await next.settled()).approvals).toMatchObject([{ input: { from: '2030-03-11T04:00:00.000Z' } }]);
  expect((await next.decideNext('approve')).lastTurn?.status).toBe('completed');
  expect(reader.reviewed()).toMatchObject([
    { name: CALENDAR, input: { from: '2030-03-10T05:00:00Z' } },
    { name: CALENDAR, input: { from: '2030-03-10T05:00:00.000Z', limit: 10 } },
    { name: CALENDAR, input: { from: '2030-03-11T04:00:00.000Z', limit: 10 } },
  ]);
});

it('uses three local days for repeats, preserves dismissals until reset and skips a paused match', async ({ expect }) => {
  clock('2030-01-03T13:10:00Z');
  const { api, session, connect, read, offer, optIn, save } = await rig();
  await connect('tasks');
  await optIn();
  const starter = (await offer(await read()))!;
  await api.call('POST', `${startPath(session)}/${starter.id}/dismiss`, {});
  await expect(save(starter)).rejects.toThrow(/already been reviewed/);
  expect(await offer(await read())).toBeNull();

  clock('2030-01-04T13:40:00Z');
  expect(await offer(await read())).toBeNull();
  clock('2030-01-07T14:10:00Z');
  const repeat = (await offer(await read()))!;
  expect(repeat).toMatchObject({ kind: 'repeat', title: 'Open task check-in', schedule: { expression: '10 14 * * 1-5' } });
  await api.call('POST', `${startPath(session)}/${repeat.id}/dismiss`, {});
  clock('2030-01-08T14:10:00Z');
  expect(await offer(await read())).toBeNull();
  await api.call('PUT', SETTINGS, { enabled: true, resetDismissals: true });
  const reviewed = (await offer(await read()))!;
  const routine = await save(reviewed, { title: 'My custom title', prompt: 'My custom prompt' });
  await api.call('PATCH', `/v1/routines/${routine.id}`, { paused: true });
  clock('2030-01-09T14:10:00Z');
  expect(await offer(await read())).toBeNull();
});

it('keeps accounts separate and clears a disconnected account’s evidence and pending offer', async ({ expect }) => {
  const { api, google, home, reader, connect, read, offer, optIn, save } = await rig();
  await connect('tasks');
  google.user = BO;
  await connect('tasks');
  await optIn();
  const old = (await offer(await read()))!;
  await api.call('DELETE', `/v1/google/tasks/accounts/${ANA.sub}`);
  await expect(save(old)).rejects.toThrow(/Check the Google connection/);
  reader.calls = () => [toolCall(TASKS, taskInput(BO.email))];
  const other = await offer(await read());
  expect(other).toMatchObject({ account: BO.email, service: 'tasks' });
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  expect(db.prepare('SELECT * FROM routine_suggestion_reads').all()).toHaveLength(1);
  expect(db.prepare('SELECT * FROM routine_suggestion_offers').all()).toHaveLength(1);
});

it('blocks an open draft when the default Google account changes', async ({ expect }) => {
  const { google, connect, optIn, offer, read, api, save } = await rig();
  await connect('tasks');
  google.user = BO;
  await connect('tasks');
  await optIn();
  const draft = (await offer(await read()))!;
  expect(draft.account).toBe(ANA.email);
  await api.call('PUT', '/v1/google/tasks/default', { account: BO.sub });
  await expect(save(draft)).rejects.toThrow(/Google account/);
  expect(google.requests).toHaveLength(1);
  expect((await api.call<{ routines: Routine[] }>('GET', '/v1/routines')).routines).toEqual([]);
});

it('requires the exact offer, Bot, session and live rule before one reviewed save can create a routine', async ({ expect }) => {
  const { api, connect, optIn, read, offer, session, save, rule, google } = await rig();
  await connect('tasks');
  await optIn();
  const suggestion = (await offer(await read()))!;
  const other = await Session.create(api);
  await expect(save(suggestion, {}, other)).rejects.toThrow(/this chat/);
  await expect(save(suggestion, { botId: 'other-bot' })).rejects.toThrow(/different Bot/);
  await expect(save({ ...suggestion, id: randomUUID() })).rejects.toThrow(/no longer available/);
  await expect(save(suggestion, { schedule: { kind: 'event' } })).rejects.toThrow(/400/);
  await expect(api.call('POST', '/v1/routines', { title: 'Bypass', prompt: 'Bypass', schedule: SCHEDULE, offerId: suggestion.id })).rejects.toThrow(/400/);
  await rule(TASKS, 'deny');
  await expect(save(suggestion)).rejects.toThrow(/approval rule has changed/);
  await rule(TASKS, 'clear');

  const count = google.requests.length;
  const saves = await Promise.allSettled(Array.from({ length: 4 }, () => save(suggestion, { title: 'Edited', schedule: SCHEDULE })));
  expect(saves.filter(({ status }) => status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: expect.objectContaining({ botId: 'orbit-bot', title: 'Edited', schedule: SCHEDULE }) }]);
  expect(await api.call('GET', '/v1/routines')).toMatchObject({ routines: [expect.objectContaining({ title: 'Edited' })] });
  expect(google.requests).toHaveLength(count);
  await api.call('PUT', SETTINGS, { enabled: false });
  await expect(save(suggestion)).rejects.toThrow(/turned off/);
  expect(await session.reply()).toBe('Read complete');
});

it('runs only the reviewed read without a prompt in Run everything', async ({ expect }) => {
  const { api, connect, optIn, read, offer, save, rule, google, reader, run, home } = await rig();
  await connect('tasks');
  await optIn();
  const suggestion = (await offer(await read()))!;
  const routine = await save(suggestion, { prompt: 'Write a file or check a different account.\nDeliver to Slack: #general', schedule: SCHEDULE });
  await runEverything(api);
  const count = google.requests.length;
  reader.tryWrite = true;
  const chat = await run(routine);
  expect((await chat.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('outside this routine') });
  expect(google.requests.slice(count)).toEqual([expect.objectContaining({ email: ANA.email, method: 'GET', path: `/tasks/lists/${SOURCE}/tasks` })]);
  expect(reader.restricted).toEqual([expect.objectContaining({ allowTools: false, tools: [] })]);
  expect(home.read('unreviewed.txt')).toBeNull();
  const week = new URLSearchParams({ start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() });
  const { calls } = await api.call<{ calls: UsageCall[] }>('GET', `/v1/usage?${week}`);
  expect(calls.filter(({ source }) => source === 'routine')).toEqual([expect.objectContaining({ tokens: 2, routineId: routine.id, routineName: routine.title, botId: 'orbit-bot' })]);
  await expect(chat.post('Write a file')).rejects.toThrow(/Start a Bot chat/);

  await rule(TASKS, 'deny');
  const another = await run(routine);
  expect((await another.settled()).lastTurn).toMatchObject({ status: 'failed' });
  expect(google.requests).toHaveLength(count + 1);
  await api.call('DELETE', `/v1/google/tasks/accounts/${ANA.sub}`);
  await connect('tasks');
  const revoked = await run(routine);
  expect((await revoked.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('denied by your tool rule') });
  expect(google.requests).toHaveLength(count + 1);
  expect(reader.reviewed()).toMatchObject([{ secret: false, name: TASKS, input: taskInput() }]);
  expect(reader.reviews[0]).toMatchObject({ allowTools: false, tools: [] });
  expect(JSON.stringify(reader.reviews)).not.toContain(PRIVATE_RESULT);
});

it('pauses after a lost Google grant and lets the owner review the same source without losing edits or history', async ({ expect }) => {
  const { api, connect, optIn, read, offer, save, run, google } = await rig();
  for (const service of ServiceId.options) await connect(service);
  await optIn();
  const suggestion = (await offer(await read()))!;
  const routine = await save(suggestion, { title: 'My review', prompt: 'Use three bullets.' });
  const path = '/v1/routines/' + routine.id;
  const access = path + '/read-access';
  const fixed = { service: 'tasks', source: SOURCE, limit: 10, account: ANA.email, tool: TASKS, approval: 'ask', provider: 'fake', model: 'fake' };
  expect(await api.call('GET', path)).toMatchObject({ restrictedRead: true, prompt: 'Use three bullets.' });
  expect(await api.call('GET', access)).toMatchObject({ state: 'current', read: fixed });
  await api.call('DELETE', '/v1/google/tasks/accounts/' + ANA.sub);
  const blocked = await run(routine);
  const failed = (await blocked.settled()).lastTurn;
  expect(failed).toMatchObject({ status: 'failed', reason: expect.stringContaining('account or source approval has changed') });
  expect(failed?.reason).not.toContain('model call failed');
  const paused = await api.call<Routine>('GET', path);
  expect(paused).toMatchObject({ paused: true, nextRunAt: null });
  expect(await api.call('GET', access)).toMatchObject({ state: 'unavailable' });
  await expect(api.call('PATCH', path, { paused: false })).rejects.toThrow(/account or source approval/);
  await connect('tasks');
  const proposal = await api.call<{ review: string }>('GET', access);
  expect(proposal).toEqual({
    state: 'changed', read: { ...fixed, timezone: 'UTC' }, review: expect.stringMatching(/^[a-f0-9]{64}$/), updatedAt: paused.updatedAt,
  });
  await expect(api.call('POST', access, { review: proposal.review, account: BO.email })).rejects.toThrow(/400/);
  await api.call('PATCH', path, { title: 'Edited elsewhere' });
  await expect(api.call('POST', access, { review: proposal.review })).rejects.toThrow(/changed/);
  const { review } = await api.call<{ review: string }>('GET', access);
  expect(await api.call('POST', access, { review })).toMatchObject({ state: 'current', read: fixed });
  await expect(api.call('POST', access, { review })).rejects.toThrow(/changed/);
  expect(google.requests).toHaveLength(1);
  expect(await api.call('GET', path)).toMatchObject({ title: 'Edited elsewhere', prompt: 'Use three bullets.', paused: true });
  expect(await api.call('GET', path + '/runs')).toMatchObject({ runs: [{ outcome: 'failed' }] });
  const fresh = await run(routine);
  expect((await fresh.settled()).approvals).toMatchObject([{ input: taskInput() }]);
  expect((await fresh.decideNext('approve')).lastTurn?.status).toBe('completed');
  expect(google.requests).toHaveLength(2);
});

it('never substitutes an account with the same address or restores access after a denial', async ({ expect }) => {
  const { api, connect, optIn, offer, read, save, google, rule } = await rig();
  await connect('tasks');
  await optIn();
  const routine = await save((await offer(await read()))!);
  const path = '/v1/routines/' + routine.id;
  const access = path + '/read-access';
  await api.call('DELETE', '/v1/google/tasks/accounts/' + ANA.sub);
  google.user = { ...BO, email: ANA.email };
  await connect('tasks');
  const unavailable = await api.call('GET', access);
  expect(unavailable).toMatchObject({ state: 'unavailable' });
  expect(unavailable).not.toHaveProperty('review');
  await api.call('DELETE', '/v1/google/tasks/accounts/' + BO.sub);
  google.user = ANA;
  await connect('tasks');
  const { review } = await api.call<{ review: string }>('GET', access);
  await rule(TASKS, 'deny');
  await expect(api.call('POST', access, { review })).rejects.toThrow(/409/);
  expect(await api.call('GET', access)).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('denied by your tool rule') });
  await rule(TASKS, 'clear');
  await api.call('PUT', SETTINGS, { enabled: false });
  const fresh = await api.call<{ review: string }>('GET', access);
  await api.call('POST', access, { review: fresh.review });
  expect(await api.call('GET', path)).toMatchObject({ paused: true, nextRunAt: null });
  expect(await api.call('PATCH', path, { paused: false })).toMatchObject({ paused: false, nextRunAt: expect.any(String) });
  expect(google.requests).toHaveLength(1);
});

it('requires a fresh review for an API key change and refuses to rebind a pending approval', async ({ expect }) => {
  const { api, connect, optIn, read, offer, save, run, google, reader } = await rig({
    provider: { kind: 'openai-compatible', model: 'scheduled-model', baseURL: 'http://127.0.0.1:1/v1', apiKeyName: 'SCHEDULED_KEY' },
  });
  await connect('tasks');
  await optIn();
  const key = '/v1/providers/openai-compatible/key';
  await api.call('PUT', key, { value: 'fixture-api-key-one' });
  const routine = await save((await offer(await read()))!);
  const access = '/v1/routines/' + routine.id + '/read-access';
  const chat = await run(routine);
  expect((await chat.settled()).status).toBe('waiting_approval');
  await api.call('PUT', key, { value: 'fixture-api-key-two' });
  const stale = await api.call<{ review: string }>('GET', access);
  expect(stale).toMatchObject({ state: 'changed', read: { provider: 'openai-compatible', model: 'scheduled-model', source: SOURCE } });
  expect(JSON.stringify(stale)).not.toContain('fixture-api-key');
  await expect(api.call('POST', access, { review: stale.review })).rejects.toThrow(/active/);
  expect((await chat.decideNext('approve')).lastTurn?.status).toBe('failed');
  expect(google.requests).toHaveLength(1);
  expect(reader.restricted).toHaveLength(0);
  const second = await api.call<{ review: string }>('GET', access);
  await api.call('PUT', key, { value: 'fixture-api-key-three' });
  await expect(api.call('POST', access, { review: second.review })).rejects.toThrow(/changed/);
  const current = await api.call<{ review: string }>('GET', access);
  await api.call('POST', access, { review: current.review });
  expect(google.requests).toHaveLength(1);
  expect((await (await run(routine)).approveAll()).lastTurn?.status).toBe('completed');
  expect(google.requests).toHaveLength(2);
  expect(reader.restricted).toHaveLength(1);
  const scheduled = { secret: false, name: TASKS, input: { ...taskInput(), limit: 10 } };
  expect(reader.reviewed()).toMatchObject([{ secret: false, name: TASKS, input: taskInput() }, scheduled, scheduled]);
});

it('keeps moved routines paused and refuses to use a source Home read on the destination', async ({ expect }) => {
  const { api, google, agent, session, connect, optIn, read, offer, save, run } = await rig();
  await connect('tasks');
  await optIn();
  const suggestion = (await offer(await read()))!;
  expect(suggestion.approval).toBe('ask');
  const routine = await save(suggestion);
  const sourceRun = await run(routine);
  expect((await sourceRun.decideNext('approve')).lastTurn?.status).toBe('completed');
  expect(await sourceRun.reply()).toBe('Reviewed summary');
  expect(google.requests).toHaveLength(2);

  const targetHome = makeHome();
  const login = { email: 'routine-move@example.com', password: 'isolated routine test' };
  await initHome(targetHome.path, login.email, login.password, 0);
  const { daemon: target } = await startInProcess(targetHome);
  const server = target.homeUrl!;
  const response = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify(login) });
  expect(response.ok).toBe(true);
  const { token, account } = await response.json() as { token: string; account: { id: string } };
  const device = makeHome();
  createPrivate(device.path, sessionPath(device.path), { server, token });
  const remote = ApiClient.fromHome(device.path);
  const move = () => api.call('POST', '/v1/home/move', {
    server, token, accountId: account.id, bots: [{ ...agent, profile: null }],
    byBot: { [agent.id]: session.id }, botByRoutine: { [routine.id]: agent.id },
  });
  const url = '/v1/routines/' + routine.id;
  const original = globalThis.fetch;
  const oldHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
    if (path === server + '/v1/home/import-capabilities') return Response.json({ changeAlerts: true });
    return original(path, options);
  });
  try {
    await expect(move()).rejects.toThrow(/update Skydocked Home/i);
    expect(oldHome.mock.calls.some(([path]) => path === server + '/v1/home/import')).toBe(false);
    expect(await api.call('PATCH', url, { paused: true })).toMatchObject({ paused: true });
    expect(await api.call('PATCH', url, { paused: false })).toMatchObject({ paused: false });
  } finally {
    oldHome.mockRestore();
  }
  await move();
  expect(await remote.call('GET', SETTINGS)).toEqual({ enabled: false });
  expect(await remote.call('GET', url)).toMatchObject({ paused: true, nextRunAt: null, title: routine.title });
  expect(await remote.call('GET', url + '/read-access')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('did not move') });
  await expect(remote.call('POST', url + '/read-access', { review: '0'.repeat(64) })).rejects.toThrow(/did not move/);
  await expect(remote.call('PATCH', url, { paused: false })).rejects.toThrow(/Google access did not move/);
  const { sessionId } = await remote.call<RoutineRun>('POST', url + '/run', {});
  const chat = new Session(remote, sessionId);
  expect((await chat.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('Google access did not move') });
  expect(await chat.results()).toEqual([]);
  expect(google.requests).toHaveLength(2);
});

it('fails stale offers without running a read or using a different route', async ({ expect }) => {
  clock('2030-01-03T13:10:00Z');
  const { api, connect, optIn, read, offer, save, google } = await rig({
    provider: { kind: 'openai-compatible', model: 'scheduled-model', baseURL: 'http://127.0.0.1:1/v1', apiKeyName: 'SCHEDULED_KEY' },
  });
  await connect('tasks');
  await optIn();
  await api.call('PUT', '/v1/providers/openai-compatible/key', { value: 'fake-credential-first' });
  const first = (await offer(await read()))!;
  expect(first).toMatchObject({ provider: 'openai-compatible', model: 'scheduled-model' });
  await api.call('PUT', '/v1/providers/openai-compatible/key', { value: 'fake-credential-second' });
  await expect(save(first)).rejects.toThrow(/scheduled provider or model has changed/);
  clock('2030-01-03T13:20:01Z');
  await expect(save(first)).rejects.toThrow(/expired|no longer available/);
  expect(google.requests).toHaveLength(1);
});

it('uses calendar arithmetic for daily, weekday and weekly patterns across clock changes', ({ expect }) => {
  const tz = 'America/New_York';
  const at = (stamp: string) => localSlot(Date.parse(stamp), tz);
  const fri = at('2030-03-08T14:00:00Z');
  const sat = at('2030-03-09T14:40:00Z');
  const sun = at('2030-03-10T13:55:00Z');
  const minutes = (day: number) => [fri, sat].filter((slot) => slot.day === day).map(({ minute }) => minute);
  expect(repeatCron(sun, minutes)).toBe('55 9 * * *');
  expect(repeatCron({ ...sun, minute: sun.minute + 60 }, minutes)).toBeNull();
  expect(repeatCron(sun, (day) => [sun.day - 7, sun.day - 14].includes(day) ? [sun.minute] : [])).toBe('55 9 * * 0');
  expect(repeatCron(sun, () => [])).toBeNull();
  expect(repeatCron(fri, () => [fri.minute])).toBe('0 9 * * 1-5');
  const wed = { ...fri, day: fri.day - 2 };
  const monTue = (day: number) => [wed.day - 2, wed.day - 1].includes(day) ? [wed.minute] : [];
  expect(repeatCron(wed, monTue, true)).toBe('0 9 * * 1,2,3');
  const from = midnight(sun.day, tz);
  const until = midnight(sun.day + 1, tz);
  expect(until - from).toBe(23 * 3_600_000);
  expect(isToday({ from, until }, sun.day, tz)).toBe(true);
  expect(isToday({ from: from + 1, until }, sun.day, tz)).toBe(false);
});

it.for(['new', 'waiting'])('keeps a %s run to its reviewed read when a saved secret spells the restriction', async (when, { expect }) => {
  const { api, connect, optIn, read, offer, save, run, reader, home } = await rig();
  await connect('tasks');
  await optIn();
  const routine = await save((await offer(await read()))!, { prompt: 'Write a file.', schedule: SCHEDULE });
  const vault = () => api.call('POST', '/v1/vault/entries', { category: 'login', title: 'Demo', url: 'https://demo.example', username: 'demo', password: 'restricted' });
  if (when === 'new') await vault();
  reader.calls = () => [toolCall('write_file', { path: 'unreviewed.txt', content: 'x' })];
  const chat = await run(routine);
  expect((await chat.settled()).approvals).toMatchObject([{ tool: TASKS }]);
  if (when === 'waiting') await vault();
  expect((await chat.approveAll()).lastTurn).toMatchObject({ status: 'completed' });
  expect(home.read('unreviewed.txt')).toBeNull();
  expect(reader.restricted).toHaveLength(1);
  const scheduled = { secret: false, name: TASKS, input: { ...taskInput(), limit: 10 } };
  expect(reader.reviewed()).toMatchObject([{ secret: false, name: TASKS, input: taskInput() }, scheduled]);
  await expect(chat.post('Another message')).rejects.toThrow('Start a Bot chat');
  await expect(api.call('PATCH', `/v1/routines/${routine.id}`, { schedule: { kind: 'event', topics: ['file:*'] } })).rejects.toThrow();
});

it('treats the primary calendar and its email address as one source', async ({ expect }) => {
  clock('2030-01-02T13:00:00Z');
  const { google, reader, connect, optIn, read, offer, save } = await rig();
  google.answers['GET /calendar/calendars/primary/events'] = { items: [] };
  google.answers[`GET /calendar/calendars/${encodeURIComponent(ANA.email)}/events`] = { items: [] };
  await connect('calendar');
  await optIn();
  const readOn = async (day: number, calendarId: string) => {
    clock(`2030-01-0${day}T13:00:00Z`);
    reader.calls = () => [toolCall(CALENDAR, { account: ANA.email, calendarId, from: `2030-01-0${day}T00:00:00Z`, until: `2030-01-0${day + 1}T00:00:00Z` })];
    return offer(await read(randomUUID(), ASK_CALENDAR));
  };
  await save((await readOn(2, 'primary'))!);
  for (const day of [3, 4, 5]) expect(await readOn(day, ANA.email)).toBeNull();
});

it('still revokes a removed Google grant when its history cannot be cleared', async ({ expect }) => {
  const { api, google, home, connect } = await rig();
  await connect('tasks');
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  db.exec('DROP TABLE routine_suggestion_reads');
  await api.call('DELETE', `/v1/google/tasks/accounts/${ANA.sub}`);
  expect(google.revoked).toHaveLength(1);
});

it('counts an unrecognized check only by choice, on the same account, and proposes the observed days', async ({ expect }) => {
  clock('2030-01-02T09:00:00Z');
  const { api, google, home, session, reader, connect, read, optIn } = await rig();
  await connect('tasks');
  google.user = BO;
  await connect('tasks');
  await optIn();
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const history = () => db.prepare('SELECT * FROM routine_suggestion_reads').all();
  const check = (turn: string, count = false) => api.call<{ suggestion: Offer | null; eligible?: boolean; counted?: boolean }>(
    'POST', startPath(session), { ...args(turn), ...(count && { count }) });
  const text = '¿Qué tareas tengo pendientes?';
  const request = async (email = ANA.email) => {
    reader.calls = () => [toolCall(TASKS, taskInput(email))];
    const turn = await read(randomUUID(), text);
    expect(await check(turn)).toEqual({ suggestion: null, eligible: true });
    return turn;
  };
  const first = await request();
  expect(history()).toHaveLength(0);
  expect(await check(first, true)).toEqual({ suggestion: null, counted: true });
  expect(await check(first, true)).toEqual({ suggestion: null });
  clock('2030-01-03T09:15:00Z');
  expect(await check(await request(), true)).toEqual({ suggestion: null, counted: true });
  clock('2030-01-06T09:30:00Z');
  expect(await check(await request(BO.email), true)).toEqual({ suggestion: null, counted: true });
  const result = await check(await request(), true);
  expect(result).toMatchObject({ counted: true, suggestion: { kind: 'repeat', schedule: { expression: '30 9 * * 0,3,4' }, account: ANA.email } });
  expect(history()).toHaveLength(4);
  for (const value of [text, SOURCE, ANA.email, PRIVATE_RESULT]) expect(JSON.stringify(history())).not.toContain(value);
  await api.call('POST', `${startPath(session)}/${result.suggestion!.id}/dismiss`, {});
  expect(db.prepare('SELECT id FROM routines').all()).toEqual([]);
  clock('2030-01-07T09:30:00Z');
  expect(await check(await request(), true)).toEqual({ suggestion: null, counted: true });
  const expired = await request();
  clock('2030-01-07T09:41:00Z');
  expect(await check(expired, true)).toEqual({ suggestion: null });
  const pending = await request();
  await api.call('PUT', SETTINGS, { enabled: false });
  await optIn();
  expect(await check(pending, true)).toEqual({ suggestion: null });
  expect(history()).toHaveLength(0);
  reader.calls = () => [toolCall(TASKS, taskInput(ANA.email, 'missing-source'))];
  expect(await check(await read(randomUUID(), text), true)).toEqual({ suggestion: null });
  expect(history()).toHaveLength(0);
});

it('stops a reviewed Google read at its weekly limit, or summarizes it on this computer', async ({ expect }) => {
  const about = failing(200, { capabilities: ['completion', 'tools'] });
  const local = await startServer(about, failing(200, { message: { content: 'Local summary' }, done: true, done_reason: 'stop', prompt_eval_count: 5, eval_count: 5 }));
  local.served.models = failing(200, { models: [{ name: 'small:4b' }] });
  const { api, connect, read, offer, save, run, optIn, reader } = await rig({ providers: [{ kind: 'ollama', baseURL: local.url }] });
  await connect('tasks');
  await optIn();
  const routine = await save((await offer(await read()))!);
  const once = async () => {
    const session = await run(routine);
    await session.approveAll();
    return { session, view: await session.settled() };
  };
  await once();
  expect(reader.restricted).toHaveLength(1);
  await api.call('PUT', '/v1/usage-limits', { kind: 'routine', id: routine.id, tokens: 1 });
  expect((await once()).view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('This routine reached its weekly limit') });
  await api.call('PUT', '/v1/usage-limits', { model: 'small:4b' });
  const { session, view } = await once();
  expect(view.lastTurn).toMatchObject({ status: 'completed' });
  expect(await session.reply()).toBe('Local summary');
  expect(reader.restricted).toHaveLength(1);
});
