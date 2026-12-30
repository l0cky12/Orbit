import { it, vi } from 'vitest';
import type { Routine } from '../src/routines/routines.js';
import { makeClockRig } from './clock-rig.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const path = '/v1/home/profile';
const bot = {
  id: 'bee', name: 'Bee', instructions: 'Keep it short', selection: null,
  profile: {
    id: 'bee', name: 'Bee', templateId: 'editor', photo: 'data:image/jpeg;base64,/9j/AA==', about: 'Editor', shape: 'bean', color: 'purple', language: 'English',
    tasks: [{ title: 'Draft', step: 'Polish', progress: 0.4 }], suggestions: [], voice: { name: 'Alice', speed: 1, source: 'kokoro', id: 'bf_alice' },
    computer: { state: 'awake', label: 'private-path' }, apps: { mail: true }, preview: 'private draft', unread: true, localToken: 'private-token',
  },
};
type Saved = { revision: number; bots: { id: string; name: string; sessionId: string; profile: unknown }[]; byBot: { bee: string }; botByRoutine: Record<string, string> };

it('explains a paused queue separately from a revision conflict when removing a Home Bot', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const saved = await api.call<Saved>('PUT', path, { revision: 0, bots: [bot] });
  const chat = new Session(api, saved.byBot.bee);
  const queue = `/v1/sessions/${chat.id}/follow-ups`;
  const waiting = await chat.send(call('write_file', { path: 'never.txt', content: 'test' }));
  const next = { id: 'next', text: 'Check seats' };
  await api.call('POST', queue, next);
  await chat.decide(waiting.approvals[0]!.callId, 'deny');
  await chat.settled();
  const remove = () => api.call('PUT', path, { revision: saved.revision, bots: [] });
  await expect(remove()).rejects.toThrow(/422.*queued messages/);
  expect(await api.call('GET', path)).toEqual(saved);
  expect(await api.call('GET', queue)).toMatchObject({ paused: true, messages: [next] });
  await api.call('DELETE', queue + '/next');
  expect(await remove()).toMatchObject({ bots: [] });
});

it('loads names, tasks and the same chat on another device without device permissions or drafts', async ({ expect }) => {
  const home = makeHome();
  const { api, daemon } = await startInProcess(home);
  expect(await api.call('GET', path)).toEqual({ revision: 0, bots: [], byBot: {}, botByRoutine: {} });
  expect(await api.call('GET', '/v1/home/revision')).toEqual({ revision: 0 });
  const payload = { revision: 0, bots: [bot] };
  const saved = await api.call<Saved>('PUT', path, payload);
  expect(await api.call('GET', '/v1/home/revision')).toEqual({ revision: saved.revision });
  expect(saved.bots[0]).toMatchObject({ ...bot, sessionId: saved.byBot.bee, profile: { templateId: 'editor', photo: bot.profile.photo, tasks: bot.profile.tasks, computer: { state: 'asleep' }, preview: '', routines: [] } });
  expect(JSON.stringify(saved)).not.toMatch(/private|apps|unread/);
  expect(await api.call('PUT', path, payload)).toEqual(saved);
  expect(await api.call('PUT', path, { revision: 1, bots: saved.bots })).toEqual(saved);
  await new Session(api, saved.byBot.bee).send('History on A');
  await daemon.stop();
  const { api: second } = await startInProcess(home);
  expect(await second.call('GET', path)).toEqual(saved);
  expect(await new Session(second, saved.byBot.bee).events()).toContainEqual(expect.objectContaining({ kind: 'turn_started', text: 'History on A' }));
  await expect(second.call('PUT', '/v1/agents', { agents: [] })).rejects.toThrow(/409/);
  await expect(second.call('PUT', path, { revision: 0, bots: [] })).rejects.toThrow(/409: .*changed on another device/);
  expect(await second.call('GET', path)).toEqual(saved);
});

it('commits one concurrent edit and rolls back an invalid session mapping without creating orphan chats', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const { byBot } = await api.call<Saved>('PUT', path, { revision: 0, bots: [bot] });
  const saves = await Promise.allSettled(['First', 'Second'].map((name) => api.call('PUT', path, { revision: 1, bots: [{ ...bot, name }] })));
  expect(saves.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(saves.filter((result) => result.status === 'rejected')).toHaveLength(1);
  const before = await api.call<Saved>('GET', path);
  expect(before).toMatchObject({ revision: 2, byBot });
  const chats = await api.call('GET', '/v1/sessions');
  const invalid = { ...bot, profile: null, id: 'invalid', sessionId: 'missing' };
  await expect(api.call('PUT', path, { revision: 2, bots: [bot, { ...bot, id: 'new', profile: null }, invalid] })).rejects.toThrow(/session|chat/);
  expect(await api.call('GET', '/v1/sessions')).toEqual(chats);
  await expect(api.call('PUT', path, { revision: 2, bots: [{ ...bot, sessionId: (await Session.create(api)).id }] })).rejects.toThrow(/409/);
  expect(await api.call('GET', path)).toEqual(before);
});

it('keeps a pre-existing roster and protects open tasks and owned routines', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const chat = await Session.create(api);
  const { id, name, instructions, selection } = bot;
  await api.call('PUT', '/v1/agents', { agents: [{ id, name, instructions, selection, sessionId: chat.id }] });
  const before = await api.call<Saved>('GET', path);
  expect(before).toMatchObject({ revision: 1, byBot: { bee: chat.id }, bots: [{ profile: null }] });
  expect(await api.call('GET', '/v1/home/revision')).toEqual({ revision: 1 });
  await expect(api.call('PUT', path, { revision: 0, bots: [] })).rejects.toThrow(/409/);
  const saved = await api.call<Saved>('PUT', path, { revision: 1, bots: [bot] });
  const remove = () => api.call('PUT', path, { revision: saved.revision, bots: [] });
  await chat.send(call('write_file', { path: 'review', content: 'text' }));
  await expect(remove()).rejects.toThrow(/409/);
  await chat.decideNext('deny');
  const plan = { title: 'Read', prompt: 'Check', schedule: { kind: 'interval', everySeconds: 600 } };
  await expect(api.call('POST', '/v1/routines', { ...plan, botId: 'other' })).rejects.toThrow(/400|404/);
  const routine = await api.call<Routine>('POST', '/v1/routines', { ...plan, botId: 'bee' });
  expect(await api.call('GET', '/v1/routines')).toMatchObject({ routines: [{ id: routine.id, botId: 'bee' }] });
  expect(await api.call('GET', path)).toMatchObject({ botByRoutine: { [routine.id]: 'bee' } });
  await expect(remove()).rejects.toThrow(/409.*routine/);
  await api.call('DELETE', '/v1/routines/' + routine.id);
  expect(await remove()).toEqual({ revision: saved.revision + 1, bots: [], byBot: {}, botByRoutine: {} });
  expect(await api.call('GET', '/v1/home/revision')).toEqual({ revision: saved.revision + 1 });
});

it('advances past an already recorded scheduled slot when the clock is reset', async ({ expect }) => {
  const { db, open, routines, latest, slots } = makeClockRig();
  const interval = { kind: 'interval' as const, everySeconds: 60 };
  const routine = routines.create({ title: 'One', prompt: 'Hello', schedule: interval }, new Date('2031-07-18T10:00:00Z'));
  const due = new Date('2031-07-18T10:01:00Z');
  routines.tick(due);
  await latest(routine, 'completed');
  db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(due.toISOString(), routine.id);
  open().tick(due);
  expect(slots(routine)).toEqual([due.toISOString()]);
  expect(routines.get(routine.id)?.nextRunAt).toBe('2031-07-18T10:02:00.000Z');
});

it('generates from the description only and rejects invalid pictures', async ({ expect }) => {
  const { api } = await startInProcess(makeHome({}, { OPENAI_API_KEY: 'example-openai-avatar-key' }));
  const send = globalThis.fetch;
  const image = '/9j/AA==';
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    if (String(url) !== 'https://api.openai.com/v1/images/generations') return send(url, options);
    return Response.json({ data: [{ b64_json: image }] });
  });
  try {
    const generate = (prompt: string) => api.call('POST', '/v1/home/avatar', { prompt });
    await expect(generate('  ')).rejects.toThrow();
    expect(await generate('Red fox')).toEqual({ image });
    expect(provider).toHaveBeenCalledWith('https://api.openai.com/v1/images/generations', expect.objectContaining({
      body: expect.stringContaining('Red fox'),
    }));
    const profile = { ...bot.profile, photo: 'https://example.org/photo.jpg' };
    await expect(api.call('PUT', path, { revision: 0, bots: [{ ...bot, profile }] })).rejects.toThrow();
  } finally {
    provider.mockRestore();
  }
});
