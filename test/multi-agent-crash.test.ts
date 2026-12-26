import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { enlist, rejoin, turnsOf, workersOf, type Bots } from './cast.js';
import { call, makeHome, spawnDaemon, until } from './helpers.js';

const APPENDS_BEFORE_THE_WORK = 2;
const APPENDS_OF_THE_WORK = 21;
const WORK = [call('send_to_agent', { to: 'Quill', message: 'hello from Pip', priority: true }), call('spawn_subagent', { title: 'Research', task: 'look' }), call('send_to_agent', { to: 'Quill', message: 'no hurry', priority: false })].join('\n');

describe.concurrent('teammates and workers, killed at any event', () => {
  const points = Array.from({ length: APPENDS_OF_THE_WORK }, (_, index) => APPENDS_BEFORE_THE_WORK + index + 1).flatMap((at) => [{ at, when: 'before' }, { at, when: 'after' }]);

  it.for(points)('deliver each message and each result once when killed $when append $at', async ({ at, when }, { expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home, { entry: 'test/crashing-daemon.mjs', env: { CRASH_AT: String(at), CRASH_WHEN: when } });
    const bots: Bots = await enlist(first.api, 'Pip', 'Quill');
    await bots.Pip!.post(WORK, 'the-work').catch(() => {});
    await Promise.race([first.exited, new Promise((resolve) => setTimeout(resolve, 1_500))]);
    await first.kill();
    expect(existsSync(join(home.path, 'crash.json'))).toBe(true);

    const { api, kill } = await spawnDaemon(home);
    const { Pip, Quill } = rejoin(api, bots);
    await Pip!.post(WORK, 'the-work').catch((error: unknown) => {
      if (!String(error).includes('409')) throw error;
    });
    await until('the parent to hear of its worker', async () => (await turnsOf(Pip!)).some(({ from }) => from?.kind === 'subagent'));
    await until('the teammate to hear', async () => (await turnsOf(Quill!)).length > 0);
    await Promise.all([Pip!.settled(), Quill!.settled()]);
    await Quill!.send('anything new?');

    const [parent, teammate] = await Promise.all([turnsOf(Pip!), turnsOf(Quill!)]);
    expect(parent.filter(({ from }) => from?.kind === 'subagent')).toHaveLength(1);
    expect(teammate.filter(({ text }) => text === 'hello from Pip')).toHaveLength(1);
    expect(teammate.filter(({ context }) => context.includes('no hurry'))).toHaveLength(1);
    expect(await workersOf(api, Pip!)).toMatchObject([{ status: 'completed', result: 'ok' }]);
    await kill();
  });
});
