import { join } from 'node:path';
import { it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import type { TurnStatus } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import type { Goal, GoalDetail } from '../src/goals/model.js';
import { initHome } from '../src/home/account.js';
import type { ModelRequest } from '../src/provider.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';

const email = 'roster@example.test';
const password = 'synthetic workshop roster password';
const fields = { outcome: 'Keep a current workshop roster', nextStep: 'Compare the seat count', trigger: 'A new roster arrives' };
const schedule = { kind: 'interval', everySeconds: 600 };
const goalPath = (id: string) => `/v1/goals/${id}`;

class Workshop extends FakeProvider {
  override async complete(request: ModelRequest, signal: AbortSignal) {
    const answer = await super.complete(request, signal);
    if (answer.stopReason !== 'end_turn') return answer;
    const prompts = request.messages.flatMap((message) => message.role === 'user'
      ? message.content.flatMap((block) => block.type === 'text' ? [block.text] : [])
      : []);
    const seats = prompts.flatMap((prompt) => /^Workshop check: (17|19) seats/m.exec(prompt)?.[1] ?? []).at(-1);
    if (!seats) return answer;
    return { ...answer, content: [{ type: 'text' as const, text: `Workshop roster has ${seats} seats` }] };
  }
}

async function run(api: ApiClient, routineId: string) {
  const started = await api.call<RoutineRun>('POST', `/v1/routines/${routineId}/run`, {});
  return until('the workshop check to complete', async () => {
    const { runs } = await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routineId}/runs`);
    return runs.find(({ id, outcome }) => id === started.id && outcome === 'completed');
  });
}

it('explicitly tracks a chat and keeps one open goal per source', async ({ expect }) => {
  const { api } = await startInProcess(makeHome(), new Workshop());
  const session = await Session.create(api);
  expect(await api.call('GET', '/v1/goals')).toEqual({ goals: [] });
  const draft = { source: { kind: 'chat', id: session.id }, ...fields };
  const first = await api.call<Goal>('POST', '/v1/goals', draft);
  expect(await api.call('POST', '/v1/goals', { ...draft, nextStep: 'A duplicate retry' })).toEqual(first);
  expect(await api.call('GET', goalPath(first.id))).toMatchObject({
    goal: { ...first, owner: 'local' }, timeline: [], pending: [], suggestion: null,
  });
  await expect(api.call('POST', '/v1/goals', { ...draft, source: { kind: 'chat', id: 'missing' } })).rejects.toThrow('404');
  const check = async (turnId: string) => {
    await session.post('Workshop check: 17 seats', turnId);
    await until('the check to appear', async () => {
      const { timeline } = await api.call<GoalDetail>('GET', goalPath(first.id));
      return timeline.some(({ reference }) => reference.kind === 'session' && reference.turnId === turnId);
    });
  };
  await check('first-check');
  await check('first-check');
  await check('second-check');
  const replayed = await api.call<GoalDetail>('GET', goalPath(first.id));
  expect(replayed.timeline).toHaveLength(2);
  expect(replayed.lastChange?.reference).toMatchObject({ turnId: 'first-check' });
  for (let repeat = 0; repeat < 21; repeat++) await check(`same-report-${repeat}`);
  const later = await api.call<GoalDetail>('GET', goalPath(first.id));
  expect(later.timeline).toHaveLength(20);
  expect(later.lastChange?.reference).toMatchObject({ turnId: 'first-check' });

  await session.send(call('ask_question', { questions: [{
    id: 'confirm-capacity', prompt: 'Which capacity should we use?', options: [{ id: '17', label: '17 seats' }, { id: '19', label: '19 seats' }],
  }] }));
  const asked = await api.call<GoalDetail>('GET', goalPath(first.id));
  const card = asked.pending.find(({ reference }) => reference.kind === 'question')?.reference;
  if (card?.kind !== 'question') throw new Error('Expected an original question reference.');
  await api.call('POST', `/v1/sessions/${card.source.sessionId}/question-cards/${card.source.callId}`, { state: 'dismissed' });
  expect(await api.call<GoalDetail>('GET', goalPath(first.id))).toMatchObject({ pending: [], suggestion: null });

  await until('the answer turn to end', async () => (await session.view()).status === 'idle');
  await session.post(call('write_file', { path: 'never-written.txt', content: 'synthetic roster' }), 'write-check');
  const approval = await until('the goal to expose the awaiting approval', async () => {
    const { pending } = await api.call<GoalDetail>('GET', goalPath(first.id));
    return pending.find(({ reference }) => reference.kind === 'approval')?.reference;
  });
  expect(approval).toMatchObject({ kind: 'approval', source: { sessionId: session.id } });
  if (approval.kind !== 'approval') throw new Error('Expected an original approval reference.');
  expect(await api.call('GET', '/v1/decisions')).toMatchObject({ decisions: [approval] });
  await api.call('POST', `/v1/sessions/${session.id}/approvals/${approval.source.callId}`, { decision: 'deny' });
  expect(await api.call<GoalDetail>('GET', goalPath(first.id))).toMatchObject({ pending: [], suggestion: null });
});

it('selects the latest nonblank reply before each end even when events arrive out of order', async ({ expect }) => {
  const home = makeHome();
  const sessionId = 'imported-chat';
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    let second = 0;
    const add = (kind: string, fields: object, session = sessionId) => {
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, second++)).toISOString();
      insert.run(session, kind, JSON.stringify({ kind, ...fields }), at);
      return at;
    };
    const start = (turnId: string) => add('turn_started', { turnId, text: 'Check the roster', context: '' });
    const say = (turnId: string, ...parts: string[]) => add('assistant_message', {
      turnId, content: parts.map((text) => ({ type: 'text', text })), stopReason: 'end_turn',
      model: 'fake', usage: { contextTokens: 10, outputTokens: 3 },
    });
    const end = (turnId: string, status: TurnStatus = 'completed') => add('turn_ended', { turnId, status, reason: '' });
    add('session_created', { title: 'Imported roster', origin: { kind: 'chat' } });

    say('out-of-order', 'Reply before both end and start');
    end('out-of-order');
    say('out-of-order', 'Reply after end');
    start('out-of-order');

    say('before-start', '  Reply before start  ');
    start('before-start');
    say('before-start', '   ');
    end('before-start');

    say('duplicate-end', 'Older reply before start');
    start('duplicate-end');
    say('duplicate-end', 'Earlier reply');
    end('duplicate-end');
    say('duplicate-end', '   ', '  Latest reply\nSecond line  ', 'Second text part');
    const at = end('duplicate-end');
    say('duplicate-end', 'Reply after final end');

    add('session_created', { title: 'Another roster', origin: { kind: 'chat' } }, 'another-chat');
    add('assistant_message', {
      turnId: 'no-reply', content: [{ type: 'text', text: 'Reply in a different chat' }], stopReason: 'end_turn',
      model: 'fake', usage: { contextTokens: 10, outputTokens: 3 },
    }, 'another-chat');
    start('no-reply');
    end('no-reply', 'cancelled');
    start('late-only');
    end('late-only');
    say('late-only', 'Reply after end');
    say('tab-only', 'Earlier visible reply');
    start('tab-only');
    say('tab-only', '\t');
    end('tab-only');
    start('interrupted');
    end('interrupted', 'failed');
    start('unfinished');
    say('unfinished', 'Unfinished reply');

    const { api } = await startInProcess(home);
    const goal = await api.call<Goal>('POST', '/v1/goals', { ...fields, source: { kind: 'chat', id: sessionId } });
    const detail = await api.call<GoalDetail>('GET', goalPath(goal.id));
    expect(detail.timeline.map(({ title, reference }) => ({ title, reference }))).toEqual([
      ['interrupted', 'Check failed'],
      ['tab-only', 'Check completed'],
      ['late-only', 'Check completed'],
      ['no-reply', 'Check stopped'],
      ['duplicate-end', 'Latest reply'],
      ['before-start', 'Reply before start'],
      ['out-of-order', 'Reply before both end and start'],
    ].map(([turnId, title]) => ({ title, reference: { kind: 'session', sessionId, turnId } })));
    expect(detail.lastChange).toMatchObject({ at, title: 'Latest reply', reference: { turnId: 'duplicate-end' } });
  } finally {
    db.close();
  }
});

it('reopens the 17-to-19 seat goal after restart, follows original evidence and clears an external decision', async ({ expect }) => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const first = await startInProcess(home, new Workshop());
  const routine = await first.api.call<Routine>('POST', '/v1/routines', {
    title: 'Workshop roster', schedule, prompt: ['Workshop check: 17 seats', call('write_page', { title: 'Workshop roster', content: '17 seats available.' })].join('\n'),
  });
  const goal = await first.api.call<Goal>('POST', '/v1/goals', { ...fields, source: { kind: 'routine', id: routine.id } });
  const one = await run(first.api, routine.id);
  const listing = await first.api.call<{ pages: { id: string }[] }>('GET', '/v1/pages');
  const [page] = listing.pages;
  if (!page) throw new Error('The first run did not produce its Page.');
  await first.api.call('PATCH', `/v1/routines/${routine.id}`, {
    prompt: [
      'Workshop check: 19 seats',
      call('edit_page', { id: page.id, version: 1, content: '19 seats available.' }),
      call('spawn_subagent', { title: 'Verify two added seats', task: 'Check the synthetic addition.' }),
      call('draft_external_message', { gmail: { to: ['coordinator@example.test'], subject: 'New workshop count', body: 'The workshop now has 19 seats.' } }),
    ].join('\n'),
  });
  const two = await run(first.api, routine.id);
  await until('one Bot handoff and the draft', async () => {
    const detail = await first.api.call<GoalDetail>('GET', goalPath(goal.id));
    return detail.timeline.some(({ kind }) => kind === 'handoff') && detail.pending.length === 1;
  });
  await first.daemon.stop();

  const restarted = await startInProcess(home, new Workshop());
  const origin = restarted.daemon.homeUrl;
  if (!origin) throw new Error('The test Home gateway did not start.');
  const signIn = async () => {
    const response = await fetch(origin + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    if (!response.ok) throw new Error(`Test sign-in failed: ${response.status}`);
    return response.json() as Promise<{ token: string; account: { id: string } }>;
  };
  const phoneLogin = await signIn();
  const desktopLogin = await signIn();
  const connected = (token: string) => ({
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const response = await fetch(origin + path, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`Home answered ${response.status}`);
      return response.json() as Promise<T>;
    },
  });
  const phone = connected(phoneLogin.token);
  const desktop = connected(desktopLogin.token);
  expect(await phone.call('GET', '/v1/goals')).toMatchObject({ goals: [{ id: goal.id, owner: phoneLogin.account.id }] });

  const detail = await phone.call<GoalDetail>('GET', goalPath(goal.id));
  expect(detail).toEqual(await desktop.call('GET', goalPath(goal.id)));
  expect(detail.lastChange).toMatchObject({
    title: 'Workshop roster has 19 seats', reference: { kind: 'session', sessionId: two.sessionId, turnId: two.id },
  });
  expect(detail.timeline.filter(({ kind }) => kind === 'check').map(({ reference }) => reference)).toEqual([
    { kind: 'session', sessionId: two.sessionId, turnId: two.id },
    { kind: 'session', sessionId: one.sessionId, turnId: one.id },
  ]);
  expect(detail.timeline.filter(({ kind }) => kind === 'handoff')).toMatchObject([{ title: 'Verify two added seats' }]);
  expect(detail.timeline.find(({ reference }) => reference.kind === 'page' && reference.version === 1)?.reference).toMatchObject({ stale: true });
  expect(detail.evidence?.reference).toEqual({ kind: 'page', id: page.id, version: 2, stale: false });
  const evidence = await phone.call<{ html: string; version: number }>('GET', `/v1/pages/${page.id}?version=2`);
  expect(evidence.version).toBe(2);
  expect(evidence.html).toContain('19 seats available.');
  expect(detail.goal.nextStep).toBe(fields.nextStep);
  expect(detail.suggestion).toMatchObject({ action: 'Review the message draft', source: detail.pending[0] });
  const original = detail.pending[0]?.reference;
  if (original?.kind !== 'draft') throw new Error('Expected an original draft reference.');
  expect(await phone.call('GET', '/v1/decisions')).toMatchObject({ decisions: [original] });
  const draftPath = `/v1/draft-cards/${original.source.draftId}`;
  expect(await desktop.call('GET', draftPath)).toMatchObject({ card: { id: original.source.draftId, state: 'pending', draft: { subject: 'New workshop count' } } });
  await desktop.call('POST', draftPath + '/discard', {});
  const reconnected = connected(phoneLogin.token);
  const again = await reconnected.call<GoalDetail>('GET', goalPath(goal.id));
  expect(again.pending).toEqual([]);
  expect(again.suggestion).toBeNull();
  expect(again.goal.nextStep).toBe(fields.nextStep);
  expect(again.timeline).toEqual(detail.timeline);
  expect(new Set(again.timeline.map(({ id }) => id)).size).toBe(again.timeline.length);

  const other = await startInProcess(makeHome());
  const foreign = await fetch(other.daemon.url + goalPath(goal.id), { headers: { authorization: `Bearer ${phoneLogin.token}` } });
  expect(foreign.status).toBe(401);
  expect(await other.api.call('GET', '/v1/goals')).toEqual({ goals: [] });
  await expect(other.api.call('GET', goalPath(goal.id))).rejects.toThrow('404');

  await desktop.call('POST', goalPath(goal.id) + '/close', { pauseSchedule: false });
  expect(await desktop.call('GET', `/v1/routines/${routine.id}`)).toMatchObject({ paused: false });
  await desktop.call('POST', goalPath(goal.id) + '/close', { pauseSchedule: true });
  expect(await desktop.call('GET', `/v1/routines/${routine.id}`)).toMatchObject({ paused: false });
  await restarted.api.call('PATCH', `/v1/routines/${routine.id}`, { prompt: 'Workshop check: 17 seats' });
  await run(restarted.api, routine.id);
  expect(await reconnected.call('GET', goalPath(goal.id))).toMatchObject({ timeline: again.timeline, lastChange: again.lastChange, pending: [] });
  const replacement = await desktop.call<Goal>('POST', '/v1/goals', { ...fields, source: { kind: 'routine', id: routine.id } });
  await desktop.call('POST', goalPath(replacement.id) + '/close', { pauseSchedule: true });
  expect(await desktop.call('GET', `/v1/routines/${routine.id}`)).toMatchObject({ paused: true, nextRunAt: null });
  await desktop.call('DELETE', `/v1/routines/${routine.id}`);
  expect(await phone.call('GET', goalPath(replacement.id))).toMatchObject({ goal: { id: replacement.id }, sourceTitle: null, schedule: null });
});

it('follows an explicitly delivered Bot handoff without pulling in unrelated work from the receiving chat', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const [sender, recipient] = await Promise.all([Session.create(api), Session.create(api)]);
  await api.call('PUT', '/v1/agents', { agents: [
    { id: 'roster', name: 'Roster', instructions: '', sessionId: sender.id },
    { id: 'reviewer', name: 'Reviewer', instructions: '', sessionId: recipient.id },
  ] });
  const makeDraft = (subject: string) => call('draft_external_message', { gmail: { to: ['coordinator@example.test'], subject, body: 'Synthetic draft' } });
  await recipient.send(makeDraft('Unrelated'));
  const goal = await api.call<Goal>('POST', '/v1/goals', { ...fields, source: { kind: 'chat', id: sender.id } });
  await sender.send(call('send_to_agent', { to: 'Reviewer', priority: true, message: makeDraft('Workshop handoff') }));
  const detail = await until('the handoff draft', async () => {
    const detail = await api.call<GoalDetail>('GET', goalPath(goal.id));
    return detail.pending.length > 0 && detail;
  });
  expect(detail.timeline.filter(({ kind }) => kind === 'handoff')).toMatchObject([
    { title: 'Handoff to Reviewer', reference: { kind: 'session', sessionId: recipient.id, turnId: expect.any(String) } },
  ]);
  expect(detail.pending).toHaveLength(1);
  const original = detail.pending[0]?.reference;
  if (original?.kind !== 'draft') throw new Error('Expected the original draft reference.');
  expect(await api.call('GET', `/v1/draft-cards/${original.source.draftId}`)).toMatchObject({ card: { draft: { subject: 'Workshop handoff' } } });
});
