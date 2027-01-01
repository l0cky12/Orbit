import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HostView } from '../src/boxes/hosts.js';
import type { BoxConnection, Target } from '../src/boxes/types.js';
import type { ApiClient } from '../src/client.js';
import { newBoxName } from './box-contract.js';
import { enlist, type Bots } from './cast.js';
import { call, makeHome, runEverything, startInProcess, until } from './helpers.js';

const address = process.env.SKYDOCKED_BOX_TEST_HOST;
const SET_UP_WITHIN_MS = 20 * 60_000;

/** Needs a real Docker host: `SKYDOCKED_BOX_TEST_HOST=unix:///var/run/docker.sock npx vitest run test/bot-computers-live.test.ts`. A host without the image builds it from `SKYDOCKED_BOX_SOURCE`. */
describe.skipIf(!address)('Bots on real computers', { timeout: 180_000 }, () => {
  const home = makeHome(process.env.SKYDOCKED_BOX_SOURCE ? { boxSource: process.env.SKYDOCKED_BOX_SOURCE } : {});
  const shared: Target = { host: 'here', box: newBoxName() };
  const own: Target = { host: 'here', box: newBoxName() };
  let api: ApiClient;
  let bots: Bots;

  const docker = (...command: string[]) => execFileSync('docker', ['--host', address ?? '', ...command], { encoding: 'utf8' }).trim();
  const inBox = ({ box }: Target, ...command: string[]) => docker('exec', `skydocked-box-${box}`, ...command);
  const boxes = async () => (await api.call<{ hosts: HostView[] }>('GET', '/v1/boxes')).hosts[0]?.boxes ?? [];
  const reviewed = async (target: Target) => ({ ...target, instanceId: (await boxes()).find(({ name }) => name === target.box)?.instanceId });
  const isRunning = ({ box }: Target) =>
    until(`${box} to run`, async () => {
      const found = (await boxes()).find(({ name }) => name === box);
      if (found?.lost) throw new Error(found.detail);
      return found?.state === 'running';
    }, SET_UP_WITHIN_MS);
  const bot = (name: string) => {
    const session = bots[name];
    if (!session) throw new Error(`no ${name}`);
    return session;
  };
  const ask = async (name: string, ...lines: string[]) => {
    const before = (await bot(name).results()).length;
    await bot(name).send(lines.join('\n'));
    return (await bot(name).results()).slice(before);
  };

  beforeAll(async () => {
    vi.stubEnv('DOCKER_CONFIG', join(home.path, 'docker'));
    ({ api } = await startInProcess(home));
    bots = await enlist(api, 'Ada', 'Ben', 'Cy', 'Dee');
    await runEverything(api);
    await api.call('POST', '/v1/boxes/hosts', { name: 'here', address, platform: 'docker' });
    await api.call('POST', '/v1/boxes/hosts/here/provision', { name: shared.box, bot: null, isPrivate: false });
    await api.call('POST', '/v1/boxes/hosts/here/provision', { name: own.box, bot: 'bot-cy', isPrivate: true });
    await Promise.all([isRunning(shared), isRunning(own)]);
    for (const name of ['ada', 'ben']) await api.call('PUT', `/v1/boxes/placement/bots/bot-${name}`, { target: await reviewed(shared) });
  }, SET_UP_WITHIN_MS);

  afterAll(async () => {
    for (const { box } of [shared, own]) {
      for (const id of docker('ps', '-aq', '--filter', `label=orbit.box=${box}`).split('\n').filter(Boolean)) docker('rm', '-f', id);
      for (const id of docker('volume', 'ls', '-q', '--filter', `label=orbit.box=${box}`).split('\n').filter(Boolean)) docker('volume', 'rm', id);
    }
  }, 60_000);

  it('lets two Bots share files on one computer, and keeps them off the others', async () => {
    expect(await ask('Ada', call('write_file', { path: 'plan.txt', content: 'meet at nine' }))).toEqual([expect.objectContaining({ status: 'ok' })]);
    expect((await ask('Ben', call('read_file', { path: 'plan.txt' })))[0]?.output).toContain('meet at nine');
    expect(inBox(shared, 'cat', '/workspace/plan.txt')).toBe('meet at nine');
    expect((await ask('Cy', call('read_file', { path: 'plan.txt' })))[0]?.status).toBe('error');
    expect((await ask('Dee', call('read_file', { path: 'plan.txt' })))[0]?.status).toBe('error');
    expect(readdirSync(join(home.path, 'workspace'))).not.toContain('plan.txt');
  });

  it('runs the commands of a Bot in its computer', async () => {
    const [result] = await ask('Ada', call('run_command', { program: 'sh', args: ['-c', 'cat /etc/hostname; cat plan.txt; echo made > by-command.txt'] }));
    expect(result).toMatchObject({ status: 'ok' });
    expect(result?.output).toContain('meet at nine');
    expect(inBox(shared, 'cat', '/workspace/by-command.txt')).toBe('made');
  });

  it('gives each Bot its own screen and browser', async () => {
    const page = 'https://example.com/';
    for (const name of ['Ada', 'Ben']) expect((await ask(name, call('browser_open', { url: page })))[0]).toMatchObject({ status: 'ok', output: expect.stringContaining('Example Domain') as string });
    expect(inBox(shared, 'ls', '/home/orbit/.agentd/bot-browsers').split('\n').sort()).toEqual(['bot-ada', 'bot-ben']);
    const screens = await Promise.all(['ada', 'ben'].map(async (name) => (await api.call<{ connection: BoxConnection }>('POST', `/v1/boxes/placement/bots/bot-${name}/screen`)).connection.desktopUrl));
    expect(new Set(screens).size).toBe(2);
    const [shot] = await ask('Ada', call('browser_screenshot', {}));
    expect(shot).toMatchObject({ status: 'ok', output: expect.stringMatching(/Attached file: \S+\.jpg/) as string });
  });

  it('refuses the private computer of another Bot', async () => {
    await expect(api.call('PUT', '/v1/boxes/placement/bots/bot-dee', { target: await reviewed(own) })).rejects.toThrow('private');
    await expect(api.call('PUT', '/v1/boxes/placement/default', { target: await reviewed(own) })).rejects.toThrow('private');
  });

  it('does not run on this computer while the computer of the Bot is off, and has its files again after', async () => {
    await api.call('POST', `/v1/boxes/hosts/here/boxes/${shared.box}/stop`);
    const [refused] = await ask('Ada', call('write_file', { path: 'while-off.txt', content: 'x' }));
    expect(refused).toMatchObject({ status: 'error', output: expect.stringContaining('stopped') as string });
    expect(readdirSync(join(home.path, 'workspace'))).not.toContain('while-off.txt');
    await api.call('POST', `/v1/boxes/hosts/here/boxes/${shared.box}/start`);
    await isRunning(shared);
    expect((await ask('Ben', call('read_file', { path: 'plan.txt' })))[0]?.output).toContain('meet at nine');
    expect((await ask('Ada', call('browser_open', { url: 'https://example.com/' })))[0]).toMatchObject({ status: 'ok' });
  });

  it('keeps a computer that a Bot uses, and deletes it after the Bot moved', async () => {
    const ownBox = (await boxes()).find(({ name }) => name === own.box);
    const remove = `/v1/boxes/hosts/here/boxes/${own.box}/instances/${ownBox?.instanceId}`;
    await expect(api.call('DELETE', remove)).rejects.toThrow('a Bot uses');
    await api.call('PUT', '/v1/boxes/placement/bots/bot-cy', { target: null });
    await api.call('DELETE', remove);
    expect((await boxes()).map(({ name }) => name)).toEqual([shared.box]);
    expect(docker('volume', 'ls', '-q', '--filter', `label=orbit.box=${own.box}`)).toBe('');
  });
});
