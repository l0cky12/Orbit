import { it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { DraftCard } from '../src/cards/draft-send/cards.js';
import type { QuestionCard } from '../src/cards/question/card.js';
import { initHome } from '../src/home/account.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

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
  expect((await fetch(`${url}/v1/decisions`)).status).toBe(401);
  expect((await fetch(`${url}/v1/decisions`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
  const initial = await inbox(device);
  expect(initial).toHaveLength(3);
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

  await save(1, []);
  expect(await inbox(api)).toEqual([]);
  const replacement = await save(2, [bot]);
  expect(replacement.byBot.editor).not.toBe(original.id);
  expect(await inbox(api)).toEqual([]);
});
