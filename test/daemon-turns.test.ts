import { join } from 'node:path';
import { it } from 'vitest';
import { readConfigFile } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { Cast, enlist, gate, turnsOf, turnWith } from './cast.js';
import { call, closeLater, makeHome, runCli, Session, spawnDaemon, startInProcess, until } from './helpers.js';
import { installStubs } from './stubs.js';

it('fails doctor with the unsupported provider version even when login status is unknown', async ({ expect }) => {
  const home = makeHome({ provider: { kind: 'codex-cli' } });
  const { path } = installStubs(home, { codex: { version: 'codex-cli 0.1.0' } });
  await spawnDaemon(home, { env: { PATH: path } });
  const { code, stdout } = await runCli(home, 'doctor');
  expect(stdout).toMatch(/FAIL +provider .*Codex cannot be used: this is version 0\.1\.0.*Install one of these versions/);
  expect(code).toBe(1);
});

it('accepts the longest Node command timer and rejects longer settings', ({ expect }) => {
  const read = (commandTimeoutMs: number) => readConfigFile(makeHome({ commandTimeoutMs }).path);
  expect(read(2_147_483_647).commandTimeoutMs).toBe(2_147_483_647);
  for (const ms of [2_147_483_648, 30 * 86_400_000]) expect(() => read(ms)).toThrow(/2147483647/);
});

it('follows only the CLI turn when a different topic finishes first', async ({ expect }) => {
  const home = makeHome();
  const child = gate();
  const root = gate();
  const cast = new Cast(async ({ heard }) => {
    if (heard.includes('desktop')) {
      await child.opened;
      return 'desktop result';
    }
    await root.opened;
    throw new Error('CLI failure');
  });
  const { api } = await startInProcess(home, cast);
  const chat = await Session.create(api);
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'child', text: 'desktop' });
  const result = runCli(home, 'send', chat.id, 'CLI prompt');
  try {
    await until('both providers', () => cast.scenes.length === 2);
    child.open();
    await turnWith(chat, 'desktop');
  } finally {
    child.open();
    root.open();
  }
  expect(await result).toEqual({ code: 1, stderr: '', stdout: expect.stringMatching(/^> CLI prompt\n\[turn failed\] .*CLI failure\n$/) });
});

it('returns at the CLI approval while another topic runs, then follows only the decided topic', async ({ expect }) => {
  const home = makeHome();
  const held = gate();
  const cast = new Cast(async ({ heard, results }) => {
    if (heard.includes('desktop')) {
      await held.opened;
      return 'other reply';
    }
    if (results.length) return 'my reply';
    return { tool: 'write_file', input: { path: 'draft', content: 'test' } };
  });
  const { api } = await startInProcess(home, cast);
  const chat = await Session.create(api);
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'child', text: 'desktop' });
  try {
    const waiting = await runCli(home, 'send', chat.id, 'write');
    const [approval] = (await chat.view()).approvals;
    expect(waiting.stdout).toContain('[needs approval]');
    expect(waiting.stdout).not.toContain('other reply');
    const decided = await runCli(home, 'deny', chat.id, approval!.callId);
    expect(decided.stdout).toContain('my reply\n[turn completed]');
    expect((await chat.view()).status).toBe('running');
  } finally {
    held.open();
  }
});

it('follows a child approval by its call ID when a root turn completes first', async ({ expect }) => {
  const home = makeHome();
  const root = gate();
  const child = gate();
  const cast = new Cast(async ({ heard, results }) => {
    if (heard.includes('root')) {
      await root.opened;
      return 'unrelated reply';
    }
    if (!results.length) return { tool: 'write_file', input: { path: 'draft', content: 'test' } };
    await child.opened;
    throw new Error('child failed');
  });
  const { api } = await startInProcess(home, cast);
  const chat = await Session.create(api);
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'child', text: 'write a draft' });
  const [approval] = (await chat.settled()).approvals;
  await chat.post('root');
  const result = runCli(home, 'deny', chat.id, approval!.callId);
  try {
    await until('child decision', () => cast.scenes.some(s => s.results.length > 0));
    root.open();
    await turnWith(chat, 'root');
  } finally {
    root.open();
    child.open();
  }
  const { code, stdout } = await result;
  expect(code).toBe(1);
  expect(stdout).toContain('[denied] ' + approval!.callId);
  expect(stdout).toContain('[turn failed] model call failed: child failed');
  expect(stdout).not.toContain('unrelated reply');
});

it('protects work in another Home topic while running, queued and waiting for approval', async ({ expect }) => {
  const held = gate();
  const cast = new Cast(async ({ results }) => {
    await held.opened;
    return results.length ? 'done' : { tool: 'write_file', input: { path: 'draft', content: 'test' } };
  });
  const { api } = await startInProcess(makeHome(), cast);
  const path = '/v1/home/profile';
  const bot = { id: 'bee', name: 'Bee', instructions: '', selection: null, profile: null };
  const saved = await api.call<{ byBot: { bee: string }; revision: number }>('PUT', path, { revision: 0, bots: [bot] });
  const chat = new Session(api, saved.byBot.bee);
  const remove = () => api.call('PUT', path, { revision: saved.revision, bots: [] });
  const send = (turnId: string, text: string) => api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId, text });
  await send('child', 'Make a plan');
  try {
    await until('the child to run', () => cast.scenes.length === 1);
    await expect(remove()).rejects.toThrow(/409.*Stop/);
    await send('next', 'continue');
    expect(await chat.events()).toContainEqual(expect.objectContaining({ kind: 'chat_pending', turnId: 'next' }));
    await expect(remove()).rejects.toThrow(/409.*Stop/);
  } finally {
    held.open();
  }
  await api.stopTurn(chat.id, 'next');
  const waiting = await chat.settled();
  expect(waiting.status).toBe('waiting_approval');
  await expect(remove()).rejects.toThrow(/409.*Stop/);
  expect(await chat.view()).toEqual(waiting);
  expect(await api.call('GET', path)).toEqual(saved);
  expect((await chat.events()).filter(e => e.kind === 'chat_cancel')).toMatchObject([{ turnId: 'next' }]);
});

it('delivers a queued teammate message once to the first new topic', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  await Pip!.send(call('send_to_agent', { to: 'Quill', message: 'check the numbers' }));
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const row = () => db.prepare("SELECT state, turn_id FROM agent_inbox WHERE kind = 'teammate' AND session_id = ?").get(Quill!.id);
  expect(row()).toEqual({ state: 'waiting', turn_id: null });
  for (const text of ['Draft a budget', 'Pick flowers']) {
    await api.call('POST', `/v1/sessions/${Quill!.id}/messages?concurrent=1`, { turnId: text, text });
  }
  const turns = await turnsOf(Quill!);
  expect(new Set(turns.map(t => t.task?.id)).size).toBe(2);
  expect(turns.map(t => t.context.includes('check the numbers'))).toEqual([true, false]);
  expect(row()).toEqual({ state: 'done', turn_id: 'Draft a budget' });
});

it('says that it is working while a reply runs, and not while a card waits', async ({ expect }) => {
  const reply = gate();
  const cast = new Cast(async ({ heard }) => {
    if (heard.includes('write')) return { tool: 'write_file', input: { path: 'draft', content: 'test' } };
    await reply.opened;
    return 'done';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const isWorking = async () => (await api.call<{ working: boolean }>('GET', '/v1/working')).working;
  expect(await isWorking()).toBe(false);
  const chat = await Session.create(api);
  await chat.post('talk');
  try {
    await until('the reply to start', () => cast.scenes.length === 1);
    expect(await isWorking()).toBe(true);
  } finally {
    reply.open();
  }
  await chat.settled();
  await until('the reply to end', async () => !(await isWorking()));
  await chat.send('write');
  expect((await chat.view()).status).toBe('waiting_approval');
  await until('the card to wait', async () => !(await isWorking()));
});
