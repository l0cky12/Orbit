import { afterEach, expect, it, vi } from 'vitest';
import { Workspace } from '../src/workspace.js';
import { Cast, enlist, gate, turnWith } from './cast.js';
import { makeHome, startInProcess, until } from './helpers.js';

afterEach(() => { vi.restoreAllMocks(); });

async function paused(worker = false) {
  const release = gate();
  const entered = gate();
  const original = Workspace.prototype.read;
  vi.spyOn(Workspace.prototype, 'read').mockImplementation(async function (this: Workspace, path, limit) {
    if (path !== 'notes') return original.call(this, path, limit);
    entered.open();
    await release.opened;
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
  const send = (turnId: string, text: string) => api.call('POST', '/v1/sessions/' + root.id + '/messages', { voiceCall: 'standard', turnId, text });
  await send('first', 'research');
  await entered.opened;
  return { root, send, release };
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

it('keeps ordinary messages out of the running turn', async () => {
  const { send, release, root } = await paused();
  try {
    await expect(root.post('ordinary')).rejects.toThrow(/still working/);
    await expect(send('second', 'capital of France?')).rejects.toThrow(/still working/);
    release.open();
    await until('result', async () => (await root.results()).length);
  } finally { release.open(); }
});
