import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { createPrivate, initHome, sessionPath } from '../src/home/account.js';
import { MemoryStore } from '../src/memory.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import type { Routine } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { enlist, quietRoom, readRoom } from './cast.js';
import { call, makeHome, runCli, Session, startInProcess, until, type Home } from './helpers.js';

const email = 'owner@example.com';
const password = 'an isolated test account';
const path = '/v1/home/profile';
const bot = { id: 'kip', name: 'Kip', instructions: 'Keep notes.', selection: null, profile: null };
const routine = { title: 'Every morning', prompt: 'Hello', schedule: { kind: 'interval', everySeconds: 86400 } };
type Profile = { byBot: { kip: string }; bots: { id: string; name: string }[]; revision: number };

async function host() {
  const home = makeHome();
  const { account } = await initHome(home.path, email, password, 0);
  const { daemon, api } = await startInProcess(home);
  if (!daemon.homeUrl) throw new Error('Skydocked Home did not start');
  return { home, daemon, api, account, server: daemon.homeUrl };
}

async function device(server: string, dir: Home = makeHome()) {
  const response = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (!response.ok) throw new Error('sign-in failed');
  const { token, account } = (await response.json()) as { token: string; account: { id: string } };
  createPrivate(dir.path, sessionPath(dir.path), { server, token });
  return { api: ApiClient.fromHome(dir.path), credentials: { server, token, accountId: account.id } };
}

function setDue(home: Home, id: string) {
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
  } finally {
    db.close();
  }
}

it('hands off a pending approval, history and a scheduled run without overlapping device sessions', async ({ expect }) => {
  const shared = await host();
  const desk = await device(shared.server);
  const saved = await desk.api.call<Profile>('PUT', path, { revision: 0, bots: [bot] });
  const pending = new Session(desk.api, saved.byBot.kip);
  const action = call('write_file', { path: 'note.txt', content: 'approved on laptop' });
  expect((await pending.send(action)).status).toBe('waiting_approval');
  const plan = await desk.api.call<Routine>('POST', '/v1/routines', { ...routine, botId: bot.id, changeAlerts: true });
  await desk.api.call('POST', '/v1/memories', { text: 'The desk remembers Monday.' });
  await desk.api.call('DELETE', '/v1/home/session');
  await expect(pending.view()).rejects.toThrow('401');
  setDue(shared.home, plan.id);
  const runs = '/v1/routines/' + plan.id + '/runs';
  await until('the scheduled run while both devices are off', async () => {
    const history = await shared.api.call<{ runs: { outcome: string }[] }>('GET', runs);
    return history.runs[0]?.outcome === 'completed';
  });
  const laptop = await device(shared.server);
  const loaded = await laptop.api.call<Profile>('GET', path);
  expect(loaded).toMatchObject({ byBot: saved.byBot, botByRoutine: { [plan.id]: bot.id }, bots: [bot] });
  expect(await laptop.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'The desk remembers Monday.' }] });
  const chat = new Session(laptop.api, loaded.byBot.kip);
  expect((await chat.decideNext('approve')).status).toBe('idle');
  expect(shared.home.read('note.txt')).toBe('approved on laptop');
  await laptop.api.call('PUT', path, { revision: loaded.revision, bots: [{ ...bot, name: 'Kip on laptop' }] });
  await chat.send('Followup on laptop');
  await laptop.api.call('DELETE', '/v1/home/session');
  const back = await device(shared.server);
  expect(await back.api.call('GET', path)).toMatchObject({ byBot: saved.byBot, bots: [{ name: 'Kip on laptop' }] });
  expect((await new Session(back.api, saved.byBot.kip).events()).filter((event) => event.kind === 'tool_started')).toHaveLength(1);
  expect(await back.api.call('GET', '/v1/search?query=Followup')).toMatchObject({ total: 1 });
  expect(await back.api.call('GET', runs)).toMatchObject({ runs: [{ trigger: 'schedule', outcome: 'completed' }] });
  expect(await back.api.call('GET', '/v1/routines/' + plan.id)).toMatchObject({ changeAlerts: true, comparisonValue: 'ok' });

  const other = await host();
  const separate = await device(other.server);
  expect(separate.credentials.accountId).not.toBe(back.credentials.accountId);
  const response = await fetch(shared.server + path, { headers: { authorization: 'Bearer ' + separate.credentials.token } });
  expect(response.status).toBe(401);
  expect(await separate.api.call('GET', path)).toMatchObject({ revision: 0, bots: [] });
  await expect(new Session(separate.api, saved.byBot.kip).view()).rejects.toThrow('404');
  expect(await separate.api.call('GET', '/v1/memories')).toEqual({ memories: [] });
  expect(await separate.api.call('GET', '/v1/routines')).toEqual({ routines: [] });
  await expect(separate.api.call('GET', '/v1/routines/' + plan.id)).rejects.toThrow(/404/);
});

it('refuses edits, pauses and deletes based on an older copy of a routine', async ({ expect }) => {
  const shared = await host();
  const desk = await device(shared.server);
  const phone = await device(shared.server);
  const initial = await desk.api.call<Routine>('POST', '/v1/routines', routine);
  const url = '/v1/routines/' + initial.id;
  const baseUpdatedAt = initial.updatedAt;
  const saved = await phone.api.call<Routine>('PATCH', url, { baseUpdatedAt, prompt: 'New on phone' });
  expect(saved.updatedAt).not.toBe(baseUpdatedAt);
  await expect(desk.api.call('PATCH', url, { baseUpdatedAt, prompt: 'Older edit' })).rejects.toThrow(/409.*changed on another device/);
  await expect(desk.api.call('PATCH', url, { baseUpdatedAt, paused: true })).rejects.toThrow(/409/);
  await expect(desk.api.call('DELETE', url + '?baseUpdatedAt=' + encodeURIComponent(baseUpdatedAt))).rejects.toThrow(/409/);
  expect(await desk.api.call('GET', url)).toEqual(saved);
  const paused = await desk.api.call<Routine>('PATCH', url, { baseUpdatedAt: saved.updatedAt, paused: true });
  expect(paused).toMatchObject({ prompt: 'New on phone', paused: true });
  await desk.api.call('DELETE', url + '?baseUpdatedAt=' + encodeURIComponent(paused.updatedAt));
  await expect(phone.api.call('GET', url)).rejects.toThrow(/404/);
});

const move = '/v1/home/move';
const empty = { bots: [], byBot: {}, botByRoutine: {} };

it('refuses moving until queued follow-ups have been sent or cancelled', async ({ expect }) => {
  const source = await startInProcess(makeHome());
  const shared = await host();
  const { credentials, api } = await device(shared.server);
  const chat = await Session.create(source.api);
  const followUps = `/v1/sessions/${chat.id}/follow-ups`;
  const request = { ...credentials, ...empty, bots: [bot], byBot: { [bot.id]: chat.id } };
  const sent = { id: 'sent', text: 'Send before moving' };
  const cancelled = { id: 'cancelled', text: 'Cancel before moving' };
  await chat.send(call('write_file', { path: 'denied.txt', content: 'synthetic' }));
  await source.api.call('POST', followUps, sent);
  await chat.decideNext('deny');

  const tryMove = () => source.api.call('POST', move, request);
  await expect(tryMove()).rejects.toThrow(/409.*resume.*cancel.*queued/i);
  expect(await source.api.call('GET', followUps)).toMatchObject({ paused: true, messages: [sent] });
  expect(await api.call('GET', path)).toMatchObject({ revision: 0, bots: [] });
  await source.api.call('POST', followUps + '/state', { paused: false });
  await until('the queued turn to finish locally', async () => (await chat.view()).lastTurn?.turnId === sent.id);

  await chat.send(call('write_file', { path: 'also-denied.txt', content: 'synthetic' }));
  await source.api.call('POST', followUps, cancelled);
  await chat.decideNext('deny');
  await expect(tryMove()).rejects.toThrow(/409.*resume.*cancel.*queued/i);
  await source.api.call('DELETE', followUps + '/cancelled');
  expect(await tryMove()).toEqual({ ok: true });

  expect(await api.call('GET', followUps)).toMatchObject({ paused: false, messages: [] });
  expect(await source.api.call('GET', followUps)).toMatchObject({ paused: false, messages: [] });
  const starts = (await new Session(api, chat.id).events()).flatMap((event) => event.kind === 'turn_started' ? [event.turnId] : []);
  expect(starts.filter((id) => id === sent.id)).toEqual([sent.id]);
  expect(starts).not.toContain(cancelled.id);
});

const recovery = move + '/follow-ups';
type ReviewedMessage = { sessionId: string; id: string; text: string; position: string; revision: string };

// An older install can have a queue without a Bot mapping or even a chat history.
function seedQueue(local: Home, owner: string, sessionId: string, text: string) {
  const db = openDatabase(join(local.path, 'agentd.sqlite'));
  try {
    db.prepare('INSERT INTO chat_follow_up_queues VALUES (?, ?, 0)').run(owner, sessionId);
    return String(db.prepare(
      'INSERT INTO chat_follow_ups (owner, session_id, id, text) VALUES (?, ?, ?, ?)',
    ).run(owner, sessionId, 'same', text).lastInsertRowid);
  } finally {
    db.close();
  }
}

it('keeps foreign messages private and refuses a cancellation reviewed before restart', async () => {
  const local = makeHome();
  const hidden = randomUUID();
  seedQueue(local, 'local', hidden, 'Mine');
  const foreign = seedQueue(local, 'foreign', randomUUID(), 'Foreign message');
  const first = await startInProcess(local);
  const review = (api: ApiClient) => api.call<{ messages: ReviewedMessage[] }>('GET', recovery);
  const previous = await review(first.api);
  expect(previous.messages).toMatchObject([{ sessionId: hidden, text: 'Mine' }]);
  await first.daemon.stop();
  const { api } = await startInProcess(local);
  const cancel = ({ position, revision }: ReviewedMessage) => api.call('POST', recovery + '/cancel', { position, revision });
  await expect(cancel(previous.messages[0]!)).rejects.toThrow(/409/);
  const { messages } = await review(api);
  expect(messages).toMatchObject([{ sessionId: hidden, text: 'Mine' }]);
  await expect(cancel({ ...messages[0]!, position: foreign })).rejects.toThrow(/409/);
  await cancel(messages[0]!);
  expect(await review(api)).toEqual({ messages: [] });
  const { credentials } = await device((await host()).server);
  await expect(api.call('POST', move, { ...empty, ...credentials })).rejects.toThrow(/409.*queued messages outside the current profile/);
  const check = openDatabase(join(local.path, 'agentd.sqlite'));
  try {
    expect(check.prepare('SELECT owner, text FROM chat_follow_ups WHERE text IS NOT NULL').all()).toEqual([
      { owner: 'foreign', text: 'Foreign message' },
    ]);
  } finally {
    check.close();
  }
});

it.each([false, true])('recovers a hidden queue after restart (reachable queue: %s)', async (reachable) => {
  const privateValue = 'synthetic-secret-from-a-legacy-queue';
  const local = makeHome({}, { TEST_KEY: privateValue });
  const first = await startInProcess(local);
  const old = randomUUID();
  const current = await Session.create(first.api);
  const queue = (id: string) => `/v1/sessions/${id}/follow-ups`;
  const approval = call('write_file', { path: 'pending.txt', content: 'synthetic' });
  await first.api.call('PUT', '/v1/agents', { agents: [{ id: bot.id, name: bot.name, instructions: bot.instructions, sessionId: current.id }] });
  const pending = (await current.send(approval)).approvals;
  await first.daemon.stop();
  seedQueue(local, 'local', old, 'Hidden message ' + privateValue);
  if (reachable) seedQueue(local, 'local', current.id, 'Reachable message');

  const source = await startInProcess(local);
  const shared = await host();
  const { credentials, api } = await device(shared.server);
  const retry = () => source.api.call('POST', move, { ...empty, ...credentials, bots: [bot], byBot: { kip: current.id } });
  await expect(retry()).rejects.toThrow(/409.*queued/i);
  expect(await api.call('GET', path)).toMatchObject({ revision: 0, bots: [] });
  await expect(api.call('GET', recovery)).rejects.toThrow(/404/);
  const review = () => source.api.call<{ messages: ReviewedMessage[] }>('GET', recovery);
  const { messages } = await review();
  expect(messages).toMatchObject([
    { sessionId: old, id: 'same', text: 'Hidden message [redacted:TEST_KEY]' },
    ...(reachable ? [{ sessionId: current.id, id: 'same', text: 'Reachable message' }] : []),
  ]);
  const cancel = ({ position, revision }: ReviewedMessage) => source.api.call('POST', recovery + '/cancel', { position, revision });
  const hidden = messages[0]!;
  await expect(api.call('POST', recovery + '/cancel', { position: hidden.position, revision: hidden.revision })).rejects.toThrow(/404/);
  await expect(source.api.call('GET', queue(old))).rejects.toThrow(/404/);
  if (reachable) {
    const visible = await source.api.call<{ messages: { revision: string }[] }>('GET', queue(current.id));
    expect(visible).toMatchObject({ paused: true });
    await source.api.call('PATCH', queue(current.id) + '/same', { text: 'Edited message', revision: visible.messages[0]!.revision });
    await expect(cancel(messages[1]!)).rejects.toThrow(/409/);
  }
  await cancel(hidden);
  await expect(cancel(hidden)).rejects.toThrow(/409/);
  expect((await review()).messages).toMatchObject(reachable ? [{ sessionId: current.id, id: 'same', text: 'Edited message' }] : []);
  if (reachable) {
    await expect(retry()).rejects.toThrow(/409.*queued/);
    await cancel((await review()).messages[0]!);
  }
  expect((await new Session(source.api, current.id).view()).approvals).toEqual(pending);
  const chat = new Session(source.api, current.id);
  await expect(retry()).rejects.toThrow(/409.*pending approvals/);
  expect((await chat.view()).approvals).toEqual(pending);
  await chat.decideNext('deny');
  expect((await chat.events()).some((event) => event.kind === 'turn_started' && event.turnId === 'same')).toBe(false);
  expect(await retry()).toEqual({ ok: true });
  expect((await new Session(api, current.id).view()).approvals).toEqual([]);
  expect(await review()).toEqual({ messages: [] });
  expect((await new Session(api, current.id).events()).some((event) => event.kind === 'turn_started' && event.turnId === 'same')).toBe(false);
});

it('keeps event routines and their history paused in Home until the owner chooses a schedule', async ({ expect }) => {
  const source = await startInProcess(makeHome());
  const shared = await host();
  const { credentials, api } = await device(shared.server);
  const event = { ...routine, changeAlerts: true, schedule: { kind: 'event', source: { kind: 'webhook' } } };
  const job = await source.api.call<Routine>('POST', '/v1/routines', event);
  const url = '/v1/routines/' + job.id;
  const run = await source.api.call<{ sessionId: string }>('POST', url + '/run');
  await new Session(source.api, run.sessionId).settled();
  await source.api.call('POST', move, { ...empty, ...credentials });
  expect(await source.api.call('GET', url)).toMatchObject({ paused: false });
  expect(await api.call('GET', url)).toMatchObject({ schedule: event.schedule, paused: true, nextRunAt: null, changeAlerts: true, comparisonValue: null });
  expect(await api.call('GET', url + '/runs')).toMatchObject({ runs: [{ sessionId: run.sessionId }] });
  await expect(api.call('POST', '/v1/routines', event)).rejects.toThrow(/409.*event/i);
  await expect(api.call('POST', url + '/hook-secret')).rejects.toThrow(/409.*event/i);
  await expect(api.call('PATCH', url, { paused: false })).rejects.toThrow(/409.*event/i);
  const changed = await api.call<Routine>('PATCH', url, { title: 'Saved for later' });
  expect(changed.paused).toBe(true);
  const timed = await api.call<Routine>('PATCH', url, { schedule: routine.schedule, paused: false });
  expect(timed.nextRunAt).toBeTruthy();
  await expect(api.call('PATCH', url, { schedule: event.schedule })).rejects.toThrow(/409.*event/i);
});

it('moves a routine to an older Home that cannot store the change-alert setting', async ({ expect }) => {
  const source = await startInProcess(makeHome());
  const shared = await host();
  const { credentials, api } = await device(shared.server);
  const plan = await source.api.call<Routine>('POST', '/v1/routines', { ...routine, changeAlerts: true });
  const fetchOriginal = globalThis.fetch;
  const importUrl = shared.server + '/v1/home/import';
  const oldHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    if (String(url) === importUrl + '-capabilities') return new Response(null, { status: 404 });
    if (String(url) === importUrl && 'changeAlerts' in JSON.parse(String(options?.body))) return new Response(null, { status: 400 });
    return fetchOriginal(url, options);
  });
  try {
    expect(await source.api.call('POST', move, { ...empty, ...credentials })).toEqual({ ok: true });
  } finally {
    oldHome.mockRestore();
  }
  expect(await api.call('GET', `/v1/routines/${plan.id}`)).toMatchObject({ changeAlerts: false, title: routine.title });
});

it('recovers the original move after losing the acknowledgement and restarting both daemons', async ({ expect }) => {
  const shared = await host();
  const local = makeHome({}, { TEST_KEY: 'local-private-credential' });
  const source = await startInProcess(local);
  const chat = await Session.create(source.api);
  await chat.send('Handoff conversation');
  await source.api.call('POST', '/v1/memories', { text: 'The workshop starts Friday.' });
  const plan = await source.api.call<Routine>('POST', '/v1/routines', routine);
  await source.api.call('PUT', '/v1/agents', { agents: [{ id: bot.id, name: bot.name, instructions: bot.instructions, sessionId: chat.id }] });
  const { credentials } = await device(shared.server);
  const request = { ...credentials, bots: [bot], byBot: { kip: chat.id }, botByRoutine: { [plan.id]: 'kip' } };
  const fetchOriginal = globalThis.fetch;
  const uploads: string[] = [];
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    if (String(url).endsWith('/cancel')) throw new Error('offline');
    const reply = await fetchOriginal(url, options);
    if (!String(url).endsWith('/import')) return reply;
    uploads.push(String(options?.body));
    await reply.text();
    throw new Error('offline after commit');
  });
  try {
    await expect(source.api.call('POST', move, request)).rejects.toThrow(/retry|try again/i);
  } finally {
    network.mockRestore();
  }
  expect(uploads).toHaveLength(1);
  for (const secret of [credentials.token, source.daemon.token, 'local-private-credential']) expect(uploads[0]).not.toContain(secret);
  await expect(chat.post('not allowed')).rejects.toThrow('409');
  await source.daemon.stop();
  await shared.daemon.stop();
  const settings = join(shared.home.path, 'home-account.json');
  const port = Number(new URL(shared.server).port);
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), port }));
  setDue(local, plan.id);
  setDue(shared.home, plan.id);
  const restarted = await startInProcess(local);
  const destination = await startInProcess(shared.home);
  if (!destination.daemon.homeUrl) throw new Error('Home did not restart');
  const arrived = await device(destination.daemon.homeUrl);
  const history = '/v1/routines/' + plan.id + '/runs';
  expect(await restarted.api.call('GET', history)).toEqual({ runs: [] });
  expect(await arrived.api.call('GET', history)).toMatchObject({ runs: [{ trigger: 'schedule' }] });
  await expect(restarted.api.call('POST', '/v1/memories', { text: 'stale client' })).rejects.toThrow('409');
  await arrived.api.call('PUT', path, { revision: 1, bots: [{ ...bot, name: 'Edited after move' }] });
  expect(await restarted.api.call('POST', move, { ...request, ...arrived.credentials })).toEqual({ ok: true });
  expect(await arrived.api.call('GET', path)).toMatchObject({ revision: 2, bots: [{ name: 'Edited after move' }], byBot: request.byBot, botByRoutine: request.botByRoutine });
  expect(await arrived.api.call('GET', '/v1/search?query=Handoff')).toMatchObject({ total: 1 });
  expect(await arrived.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'The workshop starts Friday.' }] });
  expect(await restarted.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'The workshop starts Friday.' }] });
  await expect(restarted.api.call('POST', history.replace(/runs$/, 'run'))).rejects.toThrow('409');
  await expect(arrived.api.call('POST', move, request)).rejects.toThrow('404');
});

it('keeps local work live when a move is refused, including a destination with data but no Bots', async ({ expect }) => {
  const source = await startInProcess(makeHome());
  const shared = await host();
  const { credentials } = await device(shared.server);
  const request = { ...credentials, ...empty, bots: [bot] };
  const chat = await Session.create(source.api);
  await chat.send(call('write_file', { path: 'review', content: 'test' }));
  await expect(source.api.call('POST', move, request)).rejects.toThrow(/409.*work|approval/i);
  await chat.decideNext('deny');
  await expect(source.api.call('POST', move, { ...request, forgotten: [chat.id] })).rejects.toThrow(/409/);
  await expect(source.api.call('POST', move, { ...request, accountId: crypto.randomUUID() })).rejects.toThrow(/account/);
  await expect(source.api.call('POST', move, { ...request, server: 'http://insecure.example.com' })).rejects.toThrow(/HTTPS/);
  await shared.api.call('POST', '/v1/memories', { text: 'Keep the old destination.' });
  await expect(source.api.call('POST', move, request)).rejects.toThrow(/409.*empty/);
  expect(await shared.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Keep the old destination.' }] });
  expect(await shared.api.call('GET', path)).toMatchObject({ revision: 0 });
  expect((await chat.send('Still local')).status).toBe('idle');
});

it.skipIf(process.platform === 'win32')('does not freeze the controls of a Bot that is joining Google Meet', async ({ expect }) => {
  const source = await startInProcess(makeHome(), undefined, { meetBrowser: {
    available: true, canSignIn: false, hasProfile: () => false, disconnect: () => {}, signIn: async () => {},
    open: async () => ({ read: async () => ({ state: 'waiting' }), reply: async () => false, outline: async () => [], close: async () => {} }),
  } });
  const shared = await host();
  const { credentials } = await device(shared.server);
  const { Kip } = await enlist(source.api, 'Kip');
  const room = '/v1/meetings/bots/bot-kip';
  const { active } = await source.api.call<{ active: { id: string } }>('POST', room + '/join', {
    link: 'https://meet.google.com/abc-defg-hij', consent: true, signedIn: false, useModel: false, replies: false,
  });
  const request = { ...credentials, ...empty, bots: [{ ...bot, id: 'bot-kip' }], byBot: { 'bot-kip': Kip!.id } };
  await expect(source.api.call('POST', move, request)).rejects.toThrow(/409.*Leave Google Meet/);
  await source.api.call('POST', room + '/' + active.id + '/leave', {});
  await until('the Bot leaves', async () => !(await source.api.call<{ active: unknown }>('GET', room)).active);
  expect(await source.api.call('POST', move, request)).toEqual({ ok: true });
  await expect(shared.api.call('GET', room)).rejects.toThrow('404');
});

it('refuses a different or missing account file even when a server database is restored elsewhere', async ({ expect }) => {
  const a = await host();
  const b = await host();
  await a.api.call('POST', '/v1/memories', { text: 'Only A can see this.' });
  await a.daemon.stop();
  await b.daemon.stop();
  const account = join(a.home.path, 'home-account.json');
  const original = readFileSync(account);
  writeFileSync(account, readFileSync(join(b.home.path, 'home-account.json')));
  await expect(startInProcess(a.home)).rejects.toThrow(/account/);
  unlinkSync(account);
  await expect(startInProcess(a.home)).rejects.toThrow(/account/);
  await expect(initHome(a.home.path, 'other@example.org', password, 0)).rejects.toThrow(/existing|empty|account/);
  writeFileSync(account, original, { mode: 0o600 });
  const restarted = await startInProcess(a.home);
  expect(await restarted.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Only A can see this.' }] });
});

it('restores the frozen original only with an explicit, stopped-server rollback and skips old occurrences', async ({ expect }) => {
  const shared = await host();
  const local = makeHome();
  const source = await startInProcess(local);
  const { credentials } = await device(shared.server);
  await source.api.call('POST', '/v1/memories', { text: 'Still here.' });
  const plan = await source.api.call<Routine>('POST', '/v1/routines', routine);
  await source.api.call('POST', move, { ...empty, ...credentials });
  const restore = () => runCli(local, 'home', 'restore', '--server-retired');
  expect(await restore()).toMatchObject({ code: 1, stderr: expect.stringMatching(/running/) });
  await shared.daemon.stop();
  await source.daemon.stop();
  setDue(local, plan.id);
  expect(await runCli(local, 'home', 'restore')).toMatchObject({ code: 1, stderr: expect.stringMatching(/--server-retired/) });
  expect(await restore()).toMatchObject({ code: 0, stdout: expect.stringMatching(/paused/) });
  expect(await restore()).toMatchObject({ code: 1 });
  const restored = await startInProcess(local);
  expect(await restored.api.call('GET', '/v1/routines/' + plan.id)).toMatchObject({ paused: true, nextRunAt: null });
  expect(await restored.api.call('GET', '/v1/routines/' + plan.id + '/runs')).toEqual({ runs: [] });
  expect(await restored.api.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Still here.' }] });
  await restored.api.call('POST', '/v1/memories', { text: 'Working again.' });
});

it('rolls back bad rows and refuses a late copy of a cancelled transfer, then allows a new move', async ({ expect }) => {
  const shared = await host();
  const local = makeHome();
  const { api } = await startInProcess(local);
  const { credentials, api: remote } = await device(shared.server);
  const request = { ...credentials, ...empty, bots: [bot] };
  const chat = await Session.create(api);
  await chat.send('History before the broken upload');
  await api.call('POST', '/v1/memories', { text: 'Monday training' });
  const original = globalThis.fetch;
  let payload = '';
  let status = 0;
  const broken = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (!String(url).endsWith('/import')) return original(url, init);
    payload = String(init?.body);
    const transfer = JSON.parse(payload);
    transfer.rows.memories.push(['invalid row']);
    const response = await original(url, { ...init, body: JSON.stringify(transfer) });
    status = response.status;
    return response;
  });
  try {
    await expect(api.call('POST', move, request)).rejects.toThrow(/cancelled/);
  } finally {
    broken.mockRestore();
  }
  expect(status).toBe(400);
  const late = await remote.call('POST', '/v1/home/import', JSON.parse(payload));
  expect(late).toMatchObject({ state: 'cancelled' });
  expect(await remote.call('GET', '/v1/memories')).toEqual({ memories: [] });
  expect(await remote.call('GET', '/v1/sessions')).toEqual({ sessions: [] });
  expect(await remote.call('GET', path)).toMatchObject({ revision: 0 });
  await api.call('POST', '/v1/memories', { text: 'Tuesday training' });
  expect(await api.call('POST', move, request)).toEqual({ ok: true });
  expect(await remote.call('GET', '/v1/memories')).toMatchObject({ memories: expect.arrayContaining([{ text: 'Monday training' }, { text: 'Tuesday training' }].map((row) => expect.objectContaining(row))) });
  expect(await remote.call('GET', '/v1/search?query=History')).toMatchObject({ total: 1 });
});

it('moves the current room, scoped memory, and run history, leaving forgotten chats and workspace files behind', async ({ expect }) => {
  const local = makeHome({}, { OLD_KEY: 'private-long-test-value' });
  const source = await startInProcess(local);
  const { api } = source;
  const cast = await enlist(api, 'Pip', 'Fern');
  const team = (await api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents')).agents;
  const byBot = Object.fromEntries(team.map(({ id, sessionId }) => [id, sessionId]));
  const bots = team.map(({ id, name, sessionId }) => ({ ...bot, id, name, sessionId, instructions: 'Secret private-long-test-value' }));
  const deleted = await Session.create(api);
  await api.call('POST', '/v1/sessions/' + deleted.id + '/messages', { persona: { id: 'removed', instructions: '' }, text: 'Formerconversation' });
  await deleted.settled();
  const pip = cast.Pip!;
  await api.call('POST', '/v1/sessions/' + pip.id + '/messages', { persona: { id: 'bot-pip', instructions: '' }, text: call('memory_write', { fact: 'Meeting every Monday' }) });
  await pip.settled();
  await pip.approveAll();
  const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Team', members: Object.keys(byBot) });
  await api.call('POST', '/v1/rooms/' + room.id + '/messages', { text: 'Monday agenda' });
  await quietRoom(api, room.id);
  await api.call('PATCH', '/v1/rooms/' + room.id, { speaker: 'bot-pip' });
  await api.call('POST', '/v1/rooms/' + room.id + '/messages', { text: 'Tuesday agenda', id: 'tuesday' });
  const before = await until('the answer of the speaker', async () => {
    const now = await quietRoom(api, room.id);
    return now.messages.at(-1)?.requestId === 'tuesday' && now;
  });
  const { room: everyone } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'All', members: Object.keys(byBot) });
  await api.call('PATCH', '/v1/rooms/' + everyone.id, { replyMode: 'everyone' });
  expect(before.gathers).toMatchObject([{ requestId: 'tuesday', reports: [{ authorName: 'Fern' }] }]);
  const job = await api.call<Routine>('POST', '/v1/routines', routine);
  const run = await api.call<{ sessionId: string }>('POST', '/v1/routines/' + job.id + '/run', {});
  await new Session(api, run.sessionId).settled();
  writeFileSync(local.file('private.txt'), 'private-file');
  const shared = await host();
  const { credentials, api: remote } = await device(shared.server);
  await api.call('POST', move, { ...credentials, bots, byBot, botByRoutine: { [job.id]: 'bot-pip' } });
  expect(await readRoom(remote, everyone.id)).toMatchObject({ replyMode: 'everyone', speakerId: null });
  expect(await readRoom(remote, room.id)).toMatchObject({ replyMode: 'speaker', messages: before.messages, gathers: before.gathers, speakerId: 'bot-pip', title: 'Team' });
  expect(await remote.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Meeting every Monday', scope: 'bot-pip' }] });
  expect(await remote.call('GET', '/v1/routines/' + job.id + '/runs')).toMatchObject({ runs: [{ sessionId: run.sessionId, outcome: 'completed' }] });
  expect(await remote.call('GET', '/v1/search?query=Formerconversation')).toMatchObject({ total: 0 });
  expect(JSON.stringify(await remote.call('GET', path))).not.toContain('private-long-test-value');
  expect(shared.home.read('private.txt')).toBeNull();
  expect(local.read('private.txt')).toBe('private-file');
});

it('moves facts with their sources and history, and drops only the link to a chat that stays behind', async ({ expect }) => {
  const local = makeHome();
  const { api, daemon } = await startInProcess(local);
  const { Pip: pip } = await enlist(api, 'Pip');
  const gone = await Session.create(api);
  await api.call('POST', `/v1/sessions/${gone.id}/messages`, { persona: { id: 'removed', instructions: '' }, text: 'An old chat' });
  await gone.settled();
  await daemon.stop();
  const db = openDatabase(join(local.path, 'agentd.sqlite'));
  const kept = db.prepare<[string], number>("SELECT seq FROM events WHERE session_id = ? AND kind = 'turn_started'").pluck();
  const store = new MemoryStore(db, new Secrets({}), 8_000);
  const from = (sessionId: string, callId: string, more: object) => ({ sessionId, callId, scope: null, savedBy: 'removed', evidence: { kind: 'said' as const, ...more } });
  const five = store.save({ text: 'Works until 5', category: 'user_profile' }, from('api', '1', { saidAt: '2026-01-01' })).memory;
  store.save({ text: 'Works until 3', category: 'user_profile', endsOn: '2999-01-01' }, from(gone.id, '2', { seq: kept.get(gone.id), passage: 'until 3', saidAt: '2026-02-01' }), { conflicts: [five.id], version: store.version('removed') });
  db.close();

  const again = await startInProcess(local);
  const shared = await host();
  const { credentials, api: remote } = await device(shared.server);
  const team = (await again.api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents')).agents;
  const request = { ...credentials, ...empty, bots: team.map(({ id, name, sessionId }) => ({ ...bot, id, name, sessionId })), byBot: { [team[0]!.id]: pip!.id } };
  const original = globalThis.fetch;
  const older = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => (String(url).endsWith('/import-capabilities') ? Response.json({ changeAlerts: true }) : original(url, init)));
  try {
    // An older Home would keep the temporary fact for good.
    await expect(again.api.call('POST', move, request)).rejects.toThrow(/Update Skydocked Home before moving your memory/);
  } finally {
    older.mockRestore();
  }
  expect(await again.api.call('POST', move, request)).toEqual({ ok: true });
  expect(await remote.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Works until 3', endsOn: '2999-01-01', kind: 'said' }] });
  const trace = await remote.call<{ sources: object[]; history: object[] }>('GET', '/v1/memories/sources');
  expect(trace.history).toMatchObject([{ text: 'Works until 5' }]);
  expect(trace.sources).toMatchObject([{ typed: true }, { savedBy: 'removed', passage: 'until 3' }]);
  expect(trace.sources[1]).not.toHaveProperty('open');
});

it('takes facts from a Skydocked that knows no sources, and sends it only what it understands', async ({ expect }) => {
  const shared = await host();
  const local = makeHome();
  const { api } = await startInProcess(local);
  const { credentials, api: remote } = await device(shared.server);
  await enlist(api, 'Pip');
  await api.call('POST', '/v1/memories', { text: 'Likes tea' });
  const original = globalThis.fetch;
  let rows: { memories: unknown[][]; memory_sources?: unknown } | undefined;
  const older = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/import-capabilities')) return Response.json({ changeAlerts: true, roomReplies: true, roomModes: true });
    if (String(url).endsWith('/import')) rows = JSON.parse(String(init?.body)).rows;
    return original(url, init);
  });
  const team = (await api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents')).agents;
  try {
    expect(await api.call('POST', move, { ...credentials, ...empty, bots: team.map(({ id, name, sessionId }) => ({ ...bot, id, name, sessionId })) })).toEqual({ ok: true });
  } finally {
    older.mockRestore();
  }
  expect(rows?.memories.map((row) => row.length)).toEqual([10]);
  expect(rows).not.toHaveProperty('memory_sources');
  expect(await remote.call('GET', '/v1/memories')).toMatchObject({ memories: [{ text: 'Likes tea' }] });
  expect(await remote.call('GET', '/v1/memories/sources')).toMatchObject({ sources: [{ typed: true }], history: [] });
});
