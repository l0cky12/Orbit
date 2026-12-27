import { join } from 'node:path';
import { it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { createPrivate, initHome, sessionPath } from '../src/home/account.js';
import type { Routine } from '../src/routines/routines.js';
import { call, makeHome, Session, startInProcess, until, type Home } from './helpers.js';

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
  if (!daemon.homeUrl) throw new Error('Orbit Home did not start');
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
  const plan = await desk.api.call<Routine>('POST', '/v1/routines', { ...routine, botId: bot.id });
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

  const other = await host();
  const separate = await device(other.server);
  expect(separate.credentials.accountId).not.toBe(back.credentials.accountId);
  const response = await fetch(shared.server + path, { headers: { authorization: 'Bearer ' + separate.credentials.token } });
  expect(response.status).toBe(401);
  expect(await separate.api.call('GET', path)).toMatchObject({ revision: 0, bots: [] });
  await expect(new Session(separate.api, saved.byBot.kip).view()).rejects.toThrow('404');
  expect(await separate.api.call('GET', '/v1/memories')).toEqual({ memories: [] });
  expect(await separate.api.call('GET', '/v1/routines')).toEqual({ routines: [] });
});
