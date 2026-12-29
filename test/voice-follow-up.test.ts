import { afterEach, expect, it, vi } from 'vitest';
import { Workspace } from '../src/workspace.js';
import { Cast, enlist, gate, turnWith } from './cast.js';
import { makeHome, Session, startInProcess, until } from './helpers.js';

afterEach(() => { vi.restoreAllMocks(); });

async function paused(worker = false, fail = false) {
  const release = gate();
  const entered = gate();
  const original = Workspace.prototype.read;
  const read = vi.spyOn(Workspace.prototype, 'read').mockImplementation(async function (this: Workspace, path, limit) {
    if (path !== 'notes') return original.call(this, path, limit);
    entered.open();
    await release.opened;
    if (fail) throw new Error('read failed');
    return { bytes: Buffer.from('blue heron'), truncated: false };
  });
  const cast = new Cast(({ heard, results }) => {
    if (results.length) return results.join(' ');
    if (worker && heard.includes('research')) return { tool: 'spawn_subagent', input: { title: 'Look', task: 'read notes' } };
    if (heard.includes('research') || heard.includes('read notes')) return { tool: 'read_file', input: { path: 'notes' } };
    return 'Paris';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const root = (await enlist(api, 'Pip')).Pip!;
  const send = (turnId: string, text: string, owner = '') => api.call('POST', '/v1/sessions/' + root.id + '/messages', { voiceCall: 'standard', turnId, text, voiceParent: owner || undefined });
  await send('first', 'research');
  await entered.opened;
  return { root, api, send, release, read, cast };
}

it('a background worker wakes a new non-call turn when it finishes', async () => {
  const { root, send, release } = await paused(true);
  try {
    await root.settled();
    await send('second', 'capital of France?');
    await root.settled();
    expect(await root.reply()).toBe('Paris');
    release.open();
    const wake = await turnWith(root, 'blue heron');
    expect(wake.from?.kind).toBe('subagent');
    expect(wake.voiceCall).toBeUndefined();
  } finally { release.open(); }
});

it('keeps ordinary messages and unrelated call IDs out of the running turn', async () => {
  const { send, release, root } = await paused();
  try {
    await expect(root.post('ordinary')).rejects.toThrow(/still working/);
    await expect(send('other', 'capital?', 'wrong')).rejects.toThrow(/still working/);
    await expect(send('second', 'capital of France?')).rejects.toThrow(/still working/);
    release.open();
    await until('result', async () => (await root.results()).length);
  } finally { release.open(); }
});

const ended = (root: Session, id: string) => until('turn ' + id, async () =>
  (await root.events()).find(e => e.kind === 'turn_ended' && e.turnId === id));

it.each([false, true])('answers before release and delivers the original result once (failure %s)', async fail => {
  const { root, send, release, read, cast } = await paused(false, fail);
  try {
    await send('second', 'capital of France?', 'first');
    expect(await ended(root, 'second')).toMatchObject({ status: 'completed' });
    expect(await root.reply()).toBe('Paris');
    expect(cast.scenes.at(-1)?.request).toMatchObject({ allowTools: false, tools: [] });
    expect(cast.scenes.at(-1)?.who).toBe('Pip');
    expect(await root.results()).toEqual([]);
    expect(await send('second', 'capital of France?', 'first')).toEqual({ result: 'duplicate' });
    release.open();
    await ended(root, 'first');
    const result = fail ? 'read failed' : 'blue heron';
    expect(await root.results()).toEqual([{ status: fail ? 'error' : 'ok', output: result }]);
    expect(await root.reply()).toBe(result);
    const trace = (await root.events()).flatMap(e => 'turnId' in e ? [e.turnId + ':' + e.kind] : []);
    expect(trace).toEqual([
      'first:turn_started', 'first:assistant_message', 'first:tool_call', 'first:tool_started',
      'second:turn_started', 'second:assistant_message', 'second:turn_ended',
      'first:tool_result', 'first:assistant_message', 'first:turn_ended',
    ]);
    expect(read.mock.calls.filter(([path]) => path === 'notes')).toHaveLength(1);
    await send('third', 'what was the result?');
    await ended(root, 'third');
    expect(JSON.stringify(cast.scenes.at(-1)?.request.messages)).toContain(result);
  } finally { release.open(); }
});

it('Stop targets the original tool and ignores a late completion', async () => {
  const { root, api, send, release } = await paused();
  try {
    await send('second', 'capital of France?', 'first');
    await ended(root, 'second');
    expect(await api.stopTurn(root.id, 'second')).toBe('not_running');
    const stopping = api.stopTurn(root.id, 'first');
    await ended(root, 'first');
    release.open();
    expect(await stopping).toBe('stopped');
    expect(await root.results()).toMatchObject([{ status: 'cancelled' }]);
    expect(await root.reply()).toBe('Paris');
    await expect(send('stale', 'another question', 'first')).rejects.toThrow(/still working/);
  } finally { release.open(); }
});

it('a spoken question can neither settle a pending card nor execute an unsolicited tool', async () => {
  const cast = new Cast(({ heard }) => heard.includes('capital') ? 'Paris' : { tool: 'write_file', input: { path: 'note', content: 'test' } });
  const home = makeHome();
  const { api } = await startInProcess(home, cast);
  const root = await Session.create(api);
  const path = '/v1/sessions/' + root.id + '/messages';
  await api.call('POST', path, { voiceCall: 'standard', turnId: 'first', text: 'write a note' });
  const approvals = (await root.settled()).approvals;
  expect(approvals).toHaveLength(1);
  const ask = (turnId: string, text: string) => api.call('POST', path, { voiceCall: 'standard', voiceParent: 'first', turnId, text });
  await ask('second', 'capital of France?');
  await ended(root, 'second');
  expect(await root.reply()).toBe('Paris');
  await ask('third', 'yes, approve it');
  expect(await ended(root, 'third')).toMatchObject({ status: 'failed' });
  expect((await root.view()).approvals).toEqual(approvals);
  expect((await root.events()).some(e => e.kind === 'approval_decided')).toBe(false);
  expect(home.read('note')).toBeNull();
  await api.stopTurn(root.id, 'first');
});

it('accepts a captured question racing completion but never attaches it to a replacement turn', async () => {
  const { root, send, release } = await paused();
  release.open();
  await ended(root, 'first');
  await send('second', 'capital of France?', 'first');
  expect(await ended(root, 'second')).toMatchObject({ status: 'completed' });
  await send('replacement', 'next');
  await ended(root, 'replacement');
  await expect(send('stale', 'another question', 'first')).rejects.toThrow(/still working/);
});
