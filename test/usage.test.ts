import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { FakeProvider } from '../src/fake.js';
import type { ModelRequest } from '../src/provider.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import type { UsageCall } from '../src/usage.js';
import { enlist, quietRoom, turnWith } from './cast.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';

const TOKENS = 100;

/** Reports the same count for each reply, so the calls that the provider saw are an independent total. */
class Metered extends FakeProvider {
  override async complete(request: ModelRequest, signal: AbortSignal) {
    return { ...(await super.complete(request, signal)), usage: { contextTokens: 90, outputTokens: 10 }, model: 'stub-1' };
  }
}

const range = () => ({ start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() });
const usageOf = async (api: ApiClient, window = range()) => (await api.call<{ calls: UsageCall[] }>('GET', `/v1/usage?${new URLSearchParams(window)}`)).calls;
const runRoutine = async (api: ApiClient, title: string, prompt: string, settled = `${title} to end`) => {
  const routine = await api.call<Routine>('POST', '/v1/routines', { title, prompt, botId: 'bot-pip', schedule: { kind: 'interval', everySeconds: 86_400 } });
  const run = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
  await until(settled, async () => (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routine.id}/runs`)).runs[0]?.outcome === 'completed');
  return { id: routine.id, session: new Session(api, run.sessionId) };
};
const summary = (calls: UsageCall[]) => {
  const counts: Record<string, number> = {};
  for (const { source, botId, routineName, tokens } of calls) {
    const key = [source, botId, routineName].join(' ');
    counts[key] = (counts[key] ?? 0) + (tokens ?? 0);
  }
  return counts;
};

const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const A = { provider: 'openai' };
const B = { provider: 'openrouter' };

/** The original records, written as agentd wrote them before it named the provider of a reply. */
function seed(path: string) {
  const db = openDatabase(join(path, 'agentd.sqlite'));
  const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const write = (session: string, when: string, body: { kind: string; [field: string]: unknown }) => insert.run(session, body.kind, JSON.stringify(body), when);
  const open = (session: string, origin: object, selection?: object) => write(session, at(1), { kind: 'session_created', title: session, origin, selection });
  const turn = (session: string, turnId: string, when: string, more: object) => write(session, when, { kind: 'turn_started', turnId, text: 'x', context: '', ...more });
  const reply = (session: string, turnId: string, when: string, model: string | undefined, tokens: number | null) =>
    write(session, when, { kind: 'assistant_message', turnId, content: [], stopReason: 'end_turn', model, usage: { contextTokens: tokens && tokens - 1, outputTokens: 1 } });
  const end = (session: string, turnId: string, when: string) => write(session, when, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });

  open('pip-chat', { kind: 'chat' }, B);
  turn('pip-chat', 't0', at(20, 23, 58), { persona: { id: 'pip', instructions: '' }, selection: A });
  reply('pip-chat', 't0', at(20, 23, 59), 'fast', 5000);
  reply('pip-chat', 't0', at(21, 0, 0), 'fast', 100);
  end('pip-chat', 't0', at(21, 1));
  turn('pip-chat', 't1', at(22), { selection: A });
  reply('pip-chat', 't1', at(22, 12, 1), 'fast', 300);
  reply('pip-chat', 't1', at(22, 23, 59), 'fast', 150);
  reply('pip-chat', 't1', at(23, 0, 0), 'fast', 50);
  end('pip-chat', 't1', at(23, 0, 1));
  turn('pip-chat', 't2', at(23, 1), {});
  reply('pip-chat', 't2', at(23, 2), 'fast', 145);
  reply('pip-chat', 't2', at(23, 3), 'fast', null);
  // The first of these segments made its summary with a call that nobody counted. The second repeats that summary.
  for (const minute of [4, 5]) write('pip-chat', at(23, 3, minute), { kind: 'segment_started', system: '', tools: [], summary: { text: 'x', through: 2 } });
  end('pip-chat', 't2', at(23, 4));

  // A fork of this chat, as the removed fork command wrote it: old turns again, at the time of the fork.
  open('fork', { kind: 'chat' }, B);
  turn('fork', 't1', at(24, 9), { selection: A });
  write('fork', at(24, 9), { kind: 'segment_started', system: '', tools: [], summary: { text: 'x', through: 1 } });
  reply('fork', 't1', at(24, 9), 'fast', 300);
  end('fork', 't1', at(24, 9));

  open('run', { kind: 'cron', jobId: 'digest', scheduledFor: at(22), botId: 'quill' });
  turn('run', 'r1', at(22), { selection: A });
  reply('run', 'r1', at(22, 13), 'deep', 150);
  end('run', 'r1', at(22, 14));
  open('old-run', { kind: 'trigger', jobId: 'removed', source: 'webhook', receivedAt: at(22) });
  turn('old-run', 'r2', at(24), {});
  reply('old-run', 'r2', at(24, 13), undefined, 5);
  end('old-run', 'r2', at(24, 14));
  open('gone-chat', { kind: 'chat' });
  turn('gone-chat', 'g1', at(24), { persona: { id: 'gone', instructions: '' }, selection: B, from: { kind: 'teammate', id: 'pip', name: 'Pip' } });
  reply('gone-chat', 'g1', at(24, 14), 'fast', 100);
  reply('gone-chat', 'g1', at(25), 'fast', 7000);
  end('gone-chat', 'g1', at(25, 1));
  db.prepare('INSERT INTO routines (id, title, prompt, schedule, paused, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)')
    .run('digest', 'Digest', 'x', JSON.stringify({ kind: 'interval', everySeconds: 3600 }), at(1), at(1));
  db.close();
}

describe.concurrent('recorded usage', () => {
  it('counts each reply once for whoever caused it, also after a restart', async ({ expect }) => {
    const provider = new Metered();
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');

    await Pip!.send([call('skill_list', {}), call('skill_list', {})].join('\n'));
    expect(summary(await usageOf(api))).toEqual({ 'you bot-pip ': 3 * TOKENS });

    await Pip!.send(call('send_to_agent', { to: 'Quill', message: 'check the numbers', priority: true }));
    await turnWith(Quill!, 'check the numbers');
    expect(summary(await usageOf(api))).toEqual({ 'you bot-pip ': 5 * TOKENS, 'bot bot-quill ': TOKENS });

    await Pip!.send(call('spawn_subagent', { title: 'Research', task: 'find sources' }));
    await turnWith(Pip!, 'The background worker "Research"');
    // Two calls start the worker, it makes one, and its result wakes Pip for one more.
    expect(summary(await usageOf(api))).toEqual({ 'you bot-pip ': 9 * TOKENS, 'bot bot-quill ': TOKENS });

    const digest = await runRoutine(api, 'Digest', call('spawn_subagent', { title: 'Digging', task: 'read the feeds' }));
    await turnWith(digest.session, 'The background worker "Digging"');
    const before = await usageOf(api);
    expect(summary(before.filter(({ source }) => source === 'routine'))).toEqual({ 'routine bot-pip Digest': 4 * TOKENS });
    expect(new Set(before.filter(({ source }) => source === 'routine').map(({ routineId }) => routineId))).toEqual(new Set([digest.id]));

    expect(before).toHaveLength(provider.requests.length);
    expect(before.every(({ provider: kind, model, estimated }) => kind === 'fake' && model === 'stub-1' && !estimated)).toBe(true);
    await daemon.stop();
    const again = await startInProcess(home, provider);
    expect(await usageOf(again.api)).toEqual(before);

    await again.api.call('DELETE', `/v1/routines/${digest.id}`);
    const after = await usageOf(again.api);
    expect(after).toEqual(before.map((one) => (one.source === 'routine' ? { ...one, routineName: null } : one)));
  });

  it('tells a Bot that the user asked in a room from one that another Bot asked', async ({ expect }) => {
    const provider = new Metered();
    const { api } = await startInProcess(makeHome(), provider);
    await enlist(api, 'Pip', 'Quill');
    const { room } = await api.call<{ room: { id: string } }>('POST', '/v1/rooms', { title: 'Launch', members: ['bot-pip', 'bot-quill'] });
    const complete = provider.complete.bind(provider);
    provider.complete = async (request, signal) => {
      const reply = await complete(request, signal);
      return request.system.includes('You are Pip.') ? { ...reply, content: [{ type: 'text', text: '@Quill please check' }] } : reply;
    };
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Pip start' });
    await quietRoom(api, room.id);
    await until('Quill to answer', async () => (await usageOf(api)).length === 2);
    await quietRoom(api, room.id);
    expect(summary(await usageOf(api))).toEqual({ 'you bot-pip ': TOKENS, 'bot bot-quill ': TOKENS });

    await api.call('DELETE', `/v1/rooms/${room.id}`);
    expect(summary(await usageOf(api))).toEqual({ 'you bot-pip ': TOKENS, 'bot bot-quill ': TOKENS });
  });

  it('counts the answer to a question card in a room for the user', async ({ expect }) => {
    const provider = new Metered();
    const { api } = await startInProcess(makeHome(), provider);
    await enlist(api, 'Pip', 'Quill');
    const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Launch', members: ['bot-pip', 'bot-quill'] });
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: `@Pip\n${call('ask_question', { questions: [{ id: 'db', prompt: 'Which one?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }] })}` });
    const seat = room.members[0]!.sessionId;
    const asked = await until('the question', async () => (await new Session(api, seat).events()).find(({ kind }) => kind === 'tool_result'));
    await quietRoom(api, room.id);
    const before = (await usageOf(api)).length;
    await api.call('POST', `/v1/sessions/${seat}/question-cards/${asked.kind === 'tool_result' ? asked.callId : ''}`, { state: 'answered', answers: [{ questionId: 'db', optionIds: ['a'] }] });
    await until('the next reply', async () => (await usageOf(api)).length > before);
    expect((await usageOf(api)).map(({ source }) => source)).toEqual(Array(before + 1).fill('you'));
  });

  it('counts the call that shortens a long conversation', async ({ expect }) => {
    const provider = new Metered();
    const { api } = await startInProcess(makeHome({ compactAtTokens: TOKENS }), provider);
    const session = await Session.create(api);
    await session.send('one');
    await session.send('two');
    expect((await session.events()).filter(({ kind }) => kind === 'assistant_message')).toHaveLength(2);
    expect(provider.requests).toHaveLength(3);
    expect(summary(await usageOf(api))).toEqual({ 'you  ': 3 * TOKENS });
  });

  it('counts a call that failed to shorten a conversation', async ({ expect }) => {
    const provider = new Metered();
    const { api } = await startInProcess(makeHome({ compactAtTokens: TOKENS }), provider);
    const session = await Session.create(api);
    await session.send('one');
    const complete = provider.complete.bind(provider);
    provider.complete = async (request, signal) => ({ ...(await complete(request, signal)), stopReason: 'max_tokens', stopDetail: 'length' });
    expect((await session.send('two')).lastTurn).toMatchObject({ status: 'failed', reason: 'model call failed: could not summarize the conversation (length)' });
    expect(provider.requests).toHaveLength(2);
    expect(summary(await usageOf(api))).toEqual({ 'you  ': 2 * TOKENS });
  });

  it('marks counts that the provider did not report, and answers without any text of a conversation', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await (await Session.create(api)).send('a private question');
    const calls = await usageOf(api);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ estimated: true, provider: 'fake', model: 'fake' });
    expect(Object.keys(calls[0]!).sort()).toEqual(['at', 'botId', 'estimated', 'model', 'provider', 'routineId', 'routineName', 'source', 'tokens']);
    expect(JSON.stringify(calls)).not.toContain('private');
  });

  it('reads older records with the provider, Bot and routine of their own turn', async ({ expect }) => {
    const home = makeHome();
    seed(home.path);
    const { api } = await startInProcess(home);
    const calls = await usageOf(api, { start: at(21, 0), end: at(24, 18) });
    const sumBy = (keyOf: (one: UsageCall) => string) => {
      const sums: Record<string, number> = {};
      for (const one of calls) if (one.tokens !== null) sums[keyOf(one)] = (sums[keyOf(one)] ?? 0) + one.tokens;
      return sums;
    };
    expect(calls.filter(({ tokens }) => tokens !== null)).toHaveLength(8);
    expect(calls.filter(({ tokens }) => tokens === null)).toHaveLength(2);
    expect(sumBy((one) => String(new Date(one.at).getDate()))).toEqual({ 21: 100, 22: 600, 23: 195, 24: 105 });
    expect(sumBy(({ source }) => source)).toEqual({ you: 745, routine: 155, bot: 100 });
    expect(sumBy(({ botId }) => String(botId))).toEqual({ pip: 745, quill: 150, gone: 100, null: 5 });
    expect(sumBy(({ routineId, routineName }) => `${routineId} ${routineName}`)).toEqual({ 'null null': 845, 'digest Digest': 150, 'removed null': 5 });
    expect(sumBy(({ provider, model }) => `${provider} ${model}`)).toEqual({ 'openai fast': 600, 'openai deep': 150, 'openrouter fast': 245, 'null null': 5 });
  });

  it('cuts the name of a scheduled job only after it hides a secret', async ({ expect }) => {
    const home = makeHome({}, { KEY: 'sk-live-ABCDEFGHIJ' });
    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    const now = new Date().toISOString();
    db.prepare("INSERT INTO cron_jobs (id, expression, timezone, prompt, next_run_at, created_at) VALUES ('job', '0 0 1 1 *', 'UTC', ?, NULL, ?)").run(`${'x'.repeat(48)}sk-live-ABCDEFGHIJ`, now);
    const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    for (const body of [
      { kind: 'session_created', title: '', origin: { kind: 'cron', jobId: 'job', scheduledFor: now } },
      { kind: 'turn_started', turnId: 't', text: 'x', context: '' },
      { kind: 'assistant_message', turnId: 't', content: [], stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'm' },
      { kind: 'turn_ended', turnId: 't', status: 'completed', reason: '' },
    ]) insert.run('run', body.kind, JSON.stringify(body), now);
    db.close();
    const { api } = await startInProcess(home);
    const [one] = await usageOf(api);
    expect(one?.routineName).toMatch(/^x{48}\[redacted/);
    expect(one?.routineName).not.toContain('sk-live');
  });

  it('refuses a window that is missing, backwards or longer than a week', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { start, end } = range();
    await expect(api.call('GET', '/v1/usage')).rejects.toThrow('400');
    await expect(usageOf(api, { start: end, end: start })).rejects.toThrow('400');
    await expect(usageOf(api, { start: '2026-01-01T00:00:00.000Z', end })).rejects.toThrow('400');
  });
});
