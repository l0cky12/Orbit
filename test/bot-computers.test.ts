import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxHosts, type HostView } from '../src/boxes/hosts.js';
import type { Box, Placement } from '../src/boxes/types.js';
import type { VmDriver } from '../src/boxes/vm-provider.js';
import { ApiClient } from '../src/client.js';
import * as config from '../src/config.js';
import { initHome } from '../src/home/account.js';
import { openKeychain } from '../src/keychain.js';
import { newBoxName } from './box-contract.js';
import { enlist, type Bots } from './cast.js';
import { DockerEngine } from './docker-engine.js';
import * as processes from '../src/process.js';
import { call, makeHome, onFileFinished, runEverything, Session, startInProcess, touch, until, type Home } from './helpers.js';

vi.mock('../src/process.js', async (importOriginal) => {
  const actual = await importOriginal<typeof processes>();
  return { ...actual, sandboxProblem: vi.fn(actual.sandboxProblem) };
});

afterEach(() => void vi.unstubAllEnvs());

async function startEngine(): Promise<DockerEngine> {
  const engine = await DockerEngine.start();
  onFileFinished(engine.close);
  return engine;
}

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false)).listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

/** Another agentd listens where the engine says the box is, with the token of that box. */
async function wake(engine: DockerEngine, box: string): Promise<Home> {
  const found = [...engine.containers.values()].find(({ name }) => name === `skydocked-box-${box}`);
  if (!found) throw new Error(`no container for ${box}`);
  const read = (name: string) => found.spec.Env.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
  const port = Number(read('ORBIT_BOX_PORT'));
  const home = makeHome({ port });
  writeFileSync(join(home.path, 'token'), read('ORBIT_BOX_TOKEN'), { mode: 0o600 });
  vi.stubEnv('ORBIT_BOX_PORT', String(port));
  vi.stubEnv('ORBIT_RUN', home.path);
  await startInProcess(home);
  vi.unstubAllEnvs();
  return home;
}

async function start({ mayRun = true } = {}) {
  const engine = await startEngine();
  for (let port = 7720; port <= 7819; port++) if (!(await isFree(port))) engine.busyPorts.add(String(port));
  const home = makeHome();
  const { api, daemon } = await startInProcess(home);
  const bots = await enlist(api, 'Ada', 'Ben');
  if (mayRun) await runEverything(api);
  await api.call('POST', '/v1/boxes/hosts', { name: 'here', address: engine.address });
  return { engine, home, api, daemon, bots };
}

const boxesOf = async (api: ApiClient) => (await api.call<{ hosts: HostView[] }>('GET', '/v1/boxes')).hosts[0]?.boxes ?? [];
const settled = (api: ApiClient, name: string) => until(`${name} to be set up`, async () => (await boxesOf(api)).find((box) => box.name === name && box.state !== 'starting'));
const provision = async (api: ApiClient, name: string, more: { bot?: string; isPrivate?: boolean } = {}) => {
  await api.call('POST', '/v1/boxes/hosts/here/provision', { name, bot: null, isPrivate: false, ...more });
  return settled(api, name);
};
const reviewedBox = async (api: ApiClient, box: string) => ({ host: 'here', box, instanceId: (await boxesOf(api)).find(({ name }) => name === box)?.instanceId });
const assign = async (api: ApiClient, bot: string, box: string | null) => api.call('PUT', `/v1/boxes/placement/bots/${bot}`, { target: box && await reviewedBox(api, box) });
const placementOf = async (api: ApiClient) => (await api.call<{ placement: Placement }>('GET', '/v1/boxes/placement')).placement;
const bot = (bots: Bots, name: string) => bots[name] as Session;
const lastOf = async (session: Session) => (await session.results()).at(-1);

describe('the computer of a Bot', () => {
  it('runs its file tools there and nowhere else, and shares the files with a Bot on the same one', async () => {
    const { engine, home, api, bots } = await start();
    await provision(api, 'team', { bot: 'bot-ada' });
    const guest = await wake(engine, 'team');
    await bot(bots, 'Ada').send(call('write_file', { path: 'plan.txt', content: 'nine' }));
    expect(await lastOf(bot(bots, 'Ada'))).toMatchObject({ status: 'ok' });
    expect(guest.read('plan.txt')).toBe('nine');
    expect(home.read('plan.txt')).toBeNull();

    await bot(bots, 'Ben').send(call('read_file', { path: 'plan.txt' }));
    expect(await lastOf(bot(bots, 'Ben'))).toMatchObject({ status: 'error' });
    await assign(api, 'bot-ben', 'team');
    await bot(bots, 'Ben').send(call('read_file', { path: 'plan.txt' }));
    expect((await lastOf(bot(bots, 'Ben')))?.output).toContain('nine');
  });

  it('runs a command there, also when the sandbox does not work here', async () => {
    vi.mocked(processes.sandboxProblem).mockResolvedValueOnce('no sandbox here');
    const { engine, home, api, bots } = await start();
    await provision(api, 'team', { bot: 'bot-ada' });
    const guest = await wake(engine, 'team');
    await bot(bots, 'Ada').send(call('run_command', touch('ran.txt')));
    expect(await lastOf(bot(bots, 'Ada'))).toMatchObject({ status: 'ok' });
    expect([guest.read('ran.txt'), home.read('ran.txt')]).toEqual(['', null]);

    await bot(bots, 'Ben').send(call('run_command', touch('ran.txt')));
    expect(await lastOf(bot(bots, 'Ben'))).toMatchObject({ status: 'error' });
    expect(home.read('ran.txt')).toBeNull();
  });

  it('names the computer in the approval, and refuses the call when the Bot moved before the answer', async () => {
    const { engine, home, api, bots } = await start({ mayRun: false });
    await provision(api, 'team', { bot: 'bot-ada' });
    const guest = await wake(engine, 'team');
    const ada = bot(bots, 'Ada');
    const view = await ada.send(call('write_file', { path: 'a.txt', content: 'x' }));
    expect(view.approvals[0]?.reason).toContain('on the computer team');
    await assign(api, 'bot-ada', null);
    await ada.decideNext('approve');
    expect(await lastOf(ada)).toMatchObject({ status: 'error', output: expect.stringContaining('another computer now') as string });
    expect([guest.read('a.txt'), home.read('a.txt')]).toEqual([null, null]);
  });

  it('fails the call when the computer is off, and never runs it here', async () => {
    const { home, api, bots } = await start();
    await provision(api, 'team', { bot: 'bot-ada' });
    const ada = bot(bots, 'Ada');
    await ada.send(call('write_file', { path: 'a.txt', content: 'x' }));
    expect(await lastOf(ada)).toMatchObject({ status: 'error', output: expect.stringContaining('does not answer') as string });
    await api.call('POST', '/v1/boxes/hosts/here/boxes/team/stop');
    await ada.send(call('write_file', { path: 'a.txt', content: 'x' }));
    expect(await lastOf(ada)).toMatchObject({ status: 'error', output: expect.stringContaining('stopped') as string });
    expect(home.read('a.txt')).toBeNull();
  });

  it('does not overwrite a file that changed there after the Bot read it', async () => {
    const { engine, api, bots } = await start({ mayRun: false });
    await provision(api, 'team', { bot: 'bot-ada' });
    const guest = await wake(engine, 'team');
    writeFileSync(guest.file('notes.txt'), 'one');
    const ada = bot(bots, 'Ada');
    await ada.send([call('read_file', { path: 'notes.txt' }), call('write_file', { path: 'notes.txt', content: 'two' })].join('\n'));
    writeFileSync(guest.file('notes.txt'), 'changed by Ben');
    await ada.approveAll();
    expect(await lastOf(ada)).toMatchObject({ status: 'error', output: expect.stringContaining('changed since') as string });
    expect(guest.read('notes.txt')).toBe('changed by Ben');
  });

  it('gets the files that the user sent in the chat', async () => {
    const { engine, api, bots } = await start();
    await provision(api, 'team', { bot: 'bot-ada' });
    const guest = await wake(engine, 'team');
    const { path } = await api.call<{ path: string }>('POST', '/v1/attachments', { name: 'list.txt', data: Buffer.from('milk').toString('base64') });
    const ada = bot(bots, 'Ada');
    await ada.send(`Attached file: ${path} (text/plain, 1 KB)\n${call('read_file', { path })}`);
    expect((await lastOf(ada))?.output).toContain('milk');
    expect(guest.read(path)).toBe('milk');
  });

  it('gets a saved login for the sign-in only, and the conversation never shows it', async () => {
    const { engine, api, bots } = await start();
    await provision(api, 'team', { bot: 'bot-ada' });
    await wake(engine, 'team');
    await api.call('PUT', '/v1/browser/logins/shop.example.com', { username: 'ada', password: 'hunter2-hunter2' });
    const bodies: string[] = [];
    const request = ApiClient.prototype.request;
    const spy = vi.spyOn(ApiClient.prototype, 'request').mockImplementation(function (this: ApiClient, path, options, beforeSend) {
      if (path === '/v1/box/calls') bodies.push(String(options?.body));
      return request.call(this, path, options, beforeSend);
    });
    const ada = bot(bots, 'Ada');
    await ada.send([call('browser_read', {}), call('browser_sign_in', { site: 'shop.example.com', password: { element: 1, label: 'Password' } })].join('\n'));
    await ada.approveAll();
    spy.mockRestore();
    expect(bodies.map((body) => body.includes('hunter2-hunter2'))).toEqual([false, true]);
    expect(JSON.stringify(await ada.events())).not.toContain('hunter2-hunter2');
  });
});

describe('who may use a computer', () => {
  it.for(['same name', 'same private owner'])('accepts only one concurrent provision for the %s', async (conflict) => {
    const { api, engine } = await start();
    const make = (name: string) => api.call('POST', '/v1/boxes/hosts/here/provision', { name, bot: 'bot-ada', isPrivate: conflict === 'same private owner' });
    const requests = await Promise.allSettled([make('mine'), make(conflict === 'same name' ? 'mine' : 'other')]);
    expect(requests.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(requests.find((answer) => answer.status === 'rejected')?.reason).toMatchObject({ message: expect.stringContaining('409') });
    await until('one computer to run', async () => (await boxesOf(api)).some((box) => box.state === 'running'));
    expect(engine.containers.size).toBe(1);
    expect((await placementOf(api)).privateBoxes).toHaveLength(conflict === 'same name' ? 0 : 1);
  });

  it('keeps a private computer for one Bot, and gives each Bot one at most', async () => {
    const { api } = await start();
    expect(await provision(api, 'mine', { bot: 'bot-ada', isPrivate: true })).toMatchObject({ privateBot: 'bot-ada' });
    await expect(assign(api, 'bot-ben', 'mine')).rejects.toThrow('private to another Bot');
    await expect(api.call('PUT', '/v1/boxes/placement/default', { target: await reviewedBox(api, 'mine') })).rejects.toThrow('private to one Bot');
    await expect(provision(api, 'second', { bot: 'bot-ada', isPrivate: true })).rejects.toThrow('has a private computer already');
    await expect(provision(api, 'nobody', { isPrivate: true })).rejects.toThrow('400');
    await expect(assign(api, 'bot-gone', 'mine')).rejects.toThrow('no such Bot');
  });

  it('follows the default without a choice of its own, and remembers both after a restart', async () => {
    const { engine, home, api, daemon, bots } = await start();
    await provision(api, 'team');
    await provision(api, 'mine', { bot: 'bot-ben', isPrivate: true });
    await api.call('PUT', '/v1/boxes/placement/default', { target: await reviewedBox(api, 'team') });
    const guest = await wake(engine, 'team');
    await bot(bots, 'Ada').send(call('write_file', { path: 'a.txt', content: 'x' }));
    expect(guest.read('a.txt')).toBe('x');
    const before = await placementOf(api);
    await daemon.stop();
    const again = await startInProcess(home);
    expect(await placementOf(again.api)).toEqual(before);
    expect(before).toMatchObject({ defaultBox: { box: 'team' }, assignments: [{ bot: 'bot-ben' }], privateBoxes: [{ bot: 'bot-ben' }] });
  });

  it('requires the reviewed instance for both placement routes and preserves name-only placement responses', async () => {
    const { api, engine } = await start();
    await provision(api, 'team');
    const target = { host: 'here', box: 'team' };
    for (const path of ['/v1/boxes/placement/default', '/v1/boxes/placement/bots/bot-ada']) {
      await expect(api.call('PUT', path, { target })).rejects.toThrow('400');
      await expect(api.call('PUT', path, { target: { ...target, instanceId: 'stale' } })).rejects.toThrow('409');
      expect(await placementOf(api)).toEqual({ defaultBox: null, assignments: [], privateBoxes: [] });
      await api.call('PUT', path, { target: { ...target, instanceId: engine.only().id } });
      expect(JSON.stringify(await placementOf(api))).not.toContain('instanceId');
      await api.call('PUT', path, { target: null });
    }
  });

  it('does not delete a computer that is in use, nor detach its host', async () => {
    const { engine, api } = await start();
    const team = await provision(api, 'team', { bot: 'bot-ada' });
    const remove = '/v1/boxes/hosts/here/boxes/team/instances/' + team?.instanceId;
    await expect(api.call('DELETE', remove)).rejects.toThrow('a Bot uses team');
    await expect(api.call('DELETE', '/v1/boxes/hosts/here')).rejects.toThrow('a Bot uses team');
    await assign(api, 'bot-ada', null);
    await api.call('DELETE', remove);
    expect(engine.containers.size + engine.volumes.size).toBe(0);
    await api.call('DELETE', '/v1/boxes/hosts/here');
    expect(await placementOf(api)).toEqual({ defaultBox: null, assignments: [], privateBoxes: [] });
  });
});

describe('saving placement before provisioning', () => {
  it.for([
    ['docker', 'box-placement.json'],
    ['vb', 'box-placement.json'],
    ['vb', 'box-machines.json'],
  ] as const)('on %s, preserves the old assignment and starts only the retry when writing %s fails', async ([platform, refused]) => {
    const { path } = makeHome();
    const file = join(path, 'box-placement.json');
    const target = { host: 'previous', box: 'team' };
    const original = { defaultBox: target, assignments: [{ bot: 'ada', target }], privateBoxes: [] };
    config.writePrivateJson(file, original);
    const engine = await startEngine();
    const creates: string[] = [];
    const unexpected = async () => { throw new Error('Unexpected VM operation'); };
    const driver: VmDriver = {
      check: async () => {},
      create: async (id: string) => {
        creates.push(id);
        throw new Error('Stop the simulated VM before guest installation');
      },
      status: unexpected, start: unexpected, stop: unexpected, destroy: unexpected, guest: unexpected,
    };
    const open = () => new BoxHosts({
      home: path, source: { image: '', repository: 'https://example.test/repo.git#main' }, secrets: { hide: () => {} }, hasBot: () => true,
      openKeychain: () => openKeychain({ home: path, backend: 'encrypted-file' }), driverOf: async () => driver,
    });
    const boxes = open();
    onFileFinished(async () => boxes.close());
    await boxes.attach({ name: 'lab', platform, address: platform === 'docker' ? engine.address : 'local' });
    const request = { name: 'first', bot: 'ada', isPrivate: true };
    const blocked = join(path, `${refused}.new`);
    mkdirSync(blocked);
    try {
      await expect(boxes.provision('lab', request)).rejects.toThrow();
    } finally {
      rmdirSync(blocked);
    }
    expect(boxes.placement()).toEqual(original);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);
    expect(await boxes.provider('lab').listBoxes()).toEqual([]);
    expect(existsSync(join(path, 'box-keys'))).toBe(false);
    boxes.close();
    const reopened = open();
    onFileFinished(async () => reopened.close());
    expect(reopened.placement()).toEqual(original);
    expect(await reopened.provider('lab').listBoxes()).toEqual([]);
    await reopened.provision('lab', { ...request, name: 'retry' });
    if (platform === 'docker') await until('the retry to run', async () => (await reopened.provider('lab').status('retry')).state === 'running');
    else await until('the VM create request', () => creates.length > 0);
    expect(creates.length + engine.containers.size).toBe(1);
    expect(reopened.placement().privateBoxes).toEqual([{ bot: 'ada', target: { host: 'lab', box: 'retry' } }]);
  });
});

it('manages a computer through an opted-in private Home across a restart', { timeout: 180_000 }, async () => {
  const engine = process.env.SKYDOCKED_HOME_BOX_TEST_HOST ? null : await startEngine();
  const home = makeHome();
  const email = 'boxes@example.net';
  const password = 'a disposable test password';
  await initHome(home.path, email, password, 0);
  vi.stubEnv('SKYDOCKED_PRIVATE_HOME_BOXES', '1');
  const connect = async () => {
    const { daemon } = await startInProcess(home);
    if (!daemon.homeUrl) throw new Error('Home failed to start');
    const login = await fetch(daemon.homeUrl + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    const { token } = await login.json() as { token: string };
    return { api: ApiClient.at(daemon.homeUrl, token), daemon };
  };
  const first = await connect();
  let api = first.api;
  const host = { name: 'here', address: engine?.address ?? process.env.SKYDOCKED_HOME_BOX_TEST_HOST };
  const root = '/v1/boxes/hosts/here';
  const name = newBoxName();
  const box = root + '/boxes/' + name;
  const current = async () => (await boxesOf(api)).find((item) => item.name === name);
  const running = () => until('running computer', async () => {
    const state = await current();
    if (state?.lost) throw new Error(state.detail);
    return state?.state === 'running';
  }, 60_000);
  await api.call('POST', '/v1/boxes/hosts/check', host);
  expect(await api.call('GET', '/v1/boxes')).toEqual({ hosts: [] });
  await api.call('POST', '/v1/boxes/hosts', host);
  await api.call('POST', root + '/provision', { name, bot: null, isPrivate: false });
  let instanceId: string | undefined;
  try {
    await running();
    instanceId = (await current())?.instanceId;
    expect(instanceId).toBeTruthy();
    await expect(api.call('DELETE', box + '/instances/missing')).rejects.toThrow('409');
    const id = engine?.only().id;
    await api.call('POST', box + '/stop', {});
    expect(await current()).toMatchObject({ state: 'stopped' });
    if (engine) expect(engine.only().state).toBe('exited');
    await first.daemon.stop();
    api = (await connect()).api;
    expect(await current()).toMatchObject({ state: 'stopped' });
    await api.call('POST', box + '/start', {});
    await running();
    if (engine) expect(engine.only()).toMatchObject({ id, state: 'running' });
    await expect(api.call('POST', box + '/connect', {})).rejects.toThrow('404');
  } finally {
    if (instanceId) await api.call('DELETE', box + '/instances/' + instanceId);
  }
  expect(await current()).toBeUndefined();
  if (engine) expect(engine.containers.size + engine.volumes.size).toBe(0);
  await api.call('DELETE', root);
  expect(await api.call('GET', '/v1/boxes')).toEqual({ hosts: [] });
});

describe('recovering private computers', () => {
  const target = { host: 'lab', box: 'mine' };
  const request = { name: target.box, bot: 'ada', isPrivate: true };

  function open(home: string, driver?: VmDriver) {
    const boxes = new BoxHosts({
      home, source: { image: '', repository: 'https://example.test/source.git#main' }, secrets: { hide: () => {} }, hasBot: () => true,
      openKeychain: () => openKeychain({ home, backend: 'encrypted-file' }),
      ...(driver && { driverOf: async () => driver }),
    });
    onFileFinished(async () => boxes.close());
    return boxes;
  }

  async function listedId(boxes: BoxHosts) {
    const [box] = await boxes.provider(target.host).listBoxes();
    if (!box) throw new Error('missing reservation');
    return box.instanceId;
  }

  async function missingDocker() {
    const engine = await startEngine();
    const { path } = makeHome();
    const boxes = open(path);
    await boxes.attach({ name: target.host, address: engine.address });
    await boxes.provision(target.host, request);
    await until('private computer', async () => (await boxes.provider(target.host).status(target.box)).state === 'running');
    boxes.close();
    engine.containers.clear();
    return { path, engine };
  }

  it.for([undefined, 'ben'])('blocks a same-name Docker replacement with owner %s after restart', async (owner) => {
    const { path, engine } = await missingDocker();
    const other = open(makeHome().path);
    await other.attach({ name: target.host, address: engine.address });
    await other.provider(target.host).createBox({ name: target.box }, owner);
    const boxes = open(path);
    const provider = boxes.provider(target.host);
    const before = engine.asked.length;
    expect(await provider.listBoxes()).toMatchObject([{ name: target.box, state: 'unhealthy', privateBot: 'ada', detail: expect.stringContaining('owner') }]);
    for (const action of [
      () => boxes.runtime(target, 'ada'), () => boxes.screen('ada'), () => provider.connectUrl(target.box),
      () => boxes.assign('ben', { ...target, instanceId: engine.only().id }), () => boxes.setDefault({ ...target, instanceId: engine.only().id }),
      () => provider.startBox(target.box), () => provider.stopBox(target.box),
      () => boxes.destroy(target, engine.only().id), () => provider.destroyBox(target.box),
    ]) await expect(action()).rejects.toMatchObject({ kind: 'host_denied' });
    expect(engine.asked.slice(before).every((line) => line.startsWith('GET '))).toBe(true);
    expect(engine.only().state).toBe('running');
    expect(boxes.targetFor('ada')).toEqual(target);
    await other.destroy(target, engine.only().id);
    await boxes.destroy(target, await listedId(boxes));
    expect(boxes.placement().privateBoxes).toEqual([]);
  });

  it.for(['default', 'assigned'])('rejects a stale %s choice before saving the replacement', async (mode) => {
    const engine = await startEngine();
    const { path } = makeHome();
    const first = open(path);
    const other = open(makeHome().path);
    for (const boxes of [first, other]) await boxes.attach({ name: target.host, address: engine.address });
    const { instanceId } = await first.createBox(target.host, { name: target.box });
    const reviewed = { ...target, instanceId };
    await other.destroy(target, instanceId);
    await other.createBox(target.host, { name: target.box });
    const save = () => mode === 'default' ? first.setDefault(reviewed) : first.assign('ada', reviewed);
    await expect(save()).rejects.toMatchObject({ kind: 'in_use' });
    expect(first.targetFor('ada')).toBeNull();
    expect(open(path).targetFor('ada')).toBeNull();
  });

  it('refuses replay of a release after another same-name reservation goes missing', async () => {
    const { path, engine } = await missingDocker();
    const first = open(path);
    const original = await listedId(first);
    await first.destroy(target, original);
    await first.provision(target.host, request);
    await until('a running replacement', async () => (await first.provider(target.host).status(target.box)).state === 'running');
    first.close();
    engine.containers.clear();
    const second = open(path);
    const current = await listedId(second);
    await expect(second.destroy(target, original)).rejects.toMatchObject({ kind: 'in_use' });
    expect(open(path).targetFor('ada')).toEqual(target);
    expect(current).not.toBe(original);
    await second.destroy(target, current);
    expect(open(path).targetFor('ada')).toBeNull();
  });

  it('expires legacy missing confirmations on restart without rewriting the old file', async () => {
    const { path } = await missingDocker();
    const legacy = { defaultBox: target, assignments: [], privateBoxes: [] };
    const file = join(path, 'box-placement.json');
    config.writePrivateJson(file, legacy);
    const first = open(path);
    const stale = await listedId(first);
    first.close();
    const reopened = open(path);
    await expect(reopened.destroy(target, 'missing')).rejects.toMatchObject({ kind: 'in_use' });
    await expect(reopened.destroy(target, stale)).rejects.toMatchObject({ kind: 'in_use' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(legacy);
    await reopened.destroy(target, await listedId(reopened));
    expect(open(path).targetFor('ada')).toBeNull();
  });

  it('keeps legacy placement readable and records the instance only on deliberate reassignment', async () => {
    const engine = await startEngine();
    const { path } = makeHome();
    const initial = open(path);
    await initial.attach({ name: target.host, address: engine.address });
    await initial.createBox(target.host, { name: target.box });
    initial.close();
    const legacy = { defaultBox: target, assignments: [], privateBoxes: [] };
    const file = join(path, 'box-placement.json');
    config.writePrivateJson(file, legacy);
    const reopened = open(path);
    expect(reopened.placement()).toEqual(legacy);
    await expect(reopened.runtime(target, 'ada')).resolves.toHaveProperty('url');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(legacy);
    await reopened.setDefault({ ...target, instanceId: engine.only().id });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...legacy, instances: [{ ...target, instanceId: engine.only().id }] });
    expect(reopened.placement()).toEqual(legacy);
  });

  it.for(['default', 'assigned', 'provisioned', 'private'])('keeps Bots off a same-owner Docker replacement after restart (%s)', async (mode) => {
    const engine = await startEngine();
    const { path } = makeHome();
    const first = open(path);
    const other = open(makeHome().path);
    for (const boxes of [first, other]) await boxes.attach({ name: target.host, address: engine.address });
    if (mode === 'private' || mode === 'provisioned') {
      await first.provision(target.host, { ...request, isPrivate: mode === 'private' });
      await until('a running computer', async () => (await first.provider(target.host).status(target.box)).state === 'running');
    } else {
      await first.createBox(target.host, { name: target.box });
      if (mode === 'default') await first.setDefault({ ...target, instanceId: engine.only().id });
      else await first.assign('ada', { ...target, instanceId: engine.only().id });
    }
    await expect(first.runtime(target, 'ada')).resolves.toHaveProperty('url');
    first.close();
    await other.destroy(target, engine.only().id);
    await other.provider(target.host).createBox({ name: target.box }, mode === 'private' ? 'ada' : undefined);
    const reopened = open(path);
    const replacement = engine.only().id;
    const before = engine.asked.length;
    await expect(reopened.runtime(target, 'ada')).rejects.toMatchObject({ kind: 'in_use' });
    await expect(reopened.screen('ada')).rejects.toMatchObject({ kind: 'in_use' });
    expect((await reopened.overview())[0]?.boxes).toMatchObject([{ state: 'unhealthy', conflict: true, detail: expect.stringContaining('replaced') }]);
    expect(engine.asked.slice(before).some((line) => line.includes('/containers/' + replacement))).toBe(false);
    expect(reopened.targetFor('ada')).toEqual(target);
    if (mode === 'default') await reopened.setDefault(null);
    else await reopened.assign('ada', null);
    if (mode === 'private') await expect(reopened.assign('ada', { ...target, instanceId: replacement })).rejects.toMatchObject({ kind: 'in_use' });
    else {
      await reopened.assign('ada', { ...target, instanceId: replacement });
      await expect(reopened.runtime(target, 'ada')).resolves.toHaveProperty('url');
    }
  });

  it('refuses an explicit missing confirmation when another profile has already reused the name', async () => {
    const { path, engine } = await missingDocker();
    const first = open(path);
    const other = open(makeHome().path);
    const missing = await listedId(first);
    await other.attach({ name: target.host, address: engine.address });
    await other.provider(target.host).createBox({ name: target.box }, 'ada');
    const replacement = engine.only().id;
    await expect(first.destroy(target, missing)).rejects.toMatchObject({ kind: 'in_use' });
    expect(engine.only().id).toBe(replacement);
    expect(engine.volumes.size).toBe(2);
    expect(first.targetFor('ada')).toEqual(target);
  });

  it.for(['missing', 'present', 'deleting'])('protects another profile’s replacement when the original Docker computer is %s', async (phase) => {
    const engine = await startEngine();
    const first = open(makeHome().path);
    const other = open(makeHome().path);
    for (const boxes of [first, other]) await boxes.attach({ name: target.host, address: engine.address });
    const { instanceId } = await first.createBox(target.host, { name: target.box });
    if (phase === 'missing') {
      await first.setDefault({ ...target, instanceId });
      engine.containers.clear();
      engine.volumes.clear();
    }
    const original = phase === 'missing' ? await listedId(first) : instanceId;
    let reads = 0;
    let replacement: string | undefined;
    engine.before = async (line) => {
      const swap = phase === 'deleting' ? line.startsWith('DELETE ') && line.includes('/containers/') : line.endsWith('/containers/json') && ++reads === 2;
      if (!swap) return;
      engine.before = async () => {};
      if (phase !== 'missing') await other.destroy(target, engine.only().id);
      await other.createBox(target.host, { name: target.box });
      replacement = engine.only().id;
    };
    const outcome = await first.destroy(target, original).catch((error: unknown) => error);
    expect(replacement).toBeTruthy();
    expect([...engine.containers.keys()]).toEqual([replacement]);
    expect([...engine.volumes.keys()].sort()).toEqual(engine.only().spec.HostConfig.Mounts.map(({ Source }) => Source).sort());
    expect(outcome).toMatchObject({ kind: 'in_use' });
  });

  it('keeps a delayed release from forgetting a new private Docker computer', async () => {
    const { path, engine } = await missingDocker();
    const boxes = open(path);
    const provider = boxes.provider(target.host);
    const instanceId = await listedId(boxes);
    let release = () => {};
    const blocked = new Promise<void>((resolve) => (release = resolve));
    let waiting = false;
    let reads = 0;
    engine.before = async (line) => {
      if (line.endsWith('/containers/json') && ++reads === 2) {
        waiting = true;
        await blocked;
      }
    };
    const deleting = boxes.destroy(target, instanceId);
    try {
      await until('a missing computer awaiting release', () => waiting);
      await expect(boxes.destroy(target, instanceId)).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.createBox(target.host, { name: target.box })).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.assign('ben', { ...target, instanceId })).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.setDefault({ ...target, instanceId })).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.detach(target.host)).rejects.toMatchObject({ kind: 'in_use' });
    } finally {
      release();
      await deleting;
    }
    await boxes.provision(target.host, request);
    await until('new private computer', async () => (await provider.status(target.box)).state === 'running');
    await expect(boxes.provision(target.host, { ...request, name: 'second' })).rejects.toMatchObject({ kind: 'exists' });
    expect(open(path).placement().privateBoxes).toEqual([{ bot: 'ada', target }]);
  });

  it('recovers the missing VM reservation after a failed placement write during deletion', async () => {
    const { path } = makeHome();
    const unexpected = async () => { throw new Error('Unexpected VM operation'); };
    const driver: VmDriver = {
      check: async () => {}, create: async () => { throw new Error('Simulated setup failure'); },
      destroy: vi.fn(async () => {}), status: unexpected, start: unexpected, stop: unexpected, guest: unexpected,
    };
    const boxes = open(path, driver);
    await boxes.attach({ name: target.host, platform: 'vb', address: 'local' });
    await boxes.provision(target.host, request);
    await until('failed setup', async () => (await boxes.provider(target.host).status(target.box)).lost);
    const blocked = join(path, 'box-placement.json.new');
    mkdirSync(blocked);
    try {
      const { instanceId } = await boxes.provider(target.host).status(target.box);
      await expect(boxes.destroy(target, 'missing')).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.destroy(target, instanceId)).rejects.toThrow();
    } finally {
      rmdirSync(blocked);
      boxes.close();
    }
    const reopened = open(path, driver);
    expect((await reopened.overview())[0]?.boxes).toMatchObject([{ name: target.box, state: 'unhealthy', lost: true, privateBot: 'ada', detail: expect.stringContaining('Delete') }]);
    await expect(reopened.createBox(target.host, { name: target.box })).rejects.toMatchObject({ kind: 'exists' });
    await reopened.destroy(target, await listedId(reopened));
    expect(driver.destroy).toHaveBeenCalledTimes(1);
    expect(open(path, driver).placement()).toEqual({ defaultBox: null, assignments: [], privateBoxes: [] });
  });
});

describe('concurrent computer requests', () => {
  it.for(['same name', 'same private Bot'])('accepts just one setup for the %s', async (collision) => {
    const engine = await startEngine();
    const home = makeHome();
    const hosts = new BoxHosts({
      home: home.path, source: { image: '', repository: '' }, secrets: { hide: () => {} }, hasBot: () => true,
      openKeychain: () => openKeychain({ home: home.path, backend: 'encrypted-file' }),
    });
    onFileFinished(async () => hosts.close());
    await hosts.attach({ name: 'lab', address: engine.address });
    const reserve = (name: string) => hosts.provision('lab', { name, bot: 'bot-ada', isPrivate: collision === 'same private Bot' });
    const results = await Promise.allSettled([reserve('work'), reserve(collision === 'same name' ? 'work' : 'other')]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { kind: 'exists' } });
    await until('one running computer', async () => (await hosts.provider('lab').status('work')).state === 'running');
    expect(engine.only().name).toBe('skydocked-box-work');
    expect(hosts.targetFor('bot-ada')).toEqual({ host: 'lab', box: 'work' });
    await hosts.assign('bot-ada', null);
    await hosts.destroy({ host: 'lab', box: 'work' }, engine.only().id);
    expect(engine.containers.size + engine.volumes.size).toBe(0);
  });
});

describe('setting up a computer in Docker', () => {
  const published = { name: 'ghcr.io/l0cky12/orbit-box:debian13', labels: { 'orbit.tools': '1' } };
  function holdDownload(engine: DockerEngine) {
    engine.hasImage = false;
    engine.published = published;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    engine.before = (request) => (request.endsWith('/images/create') ? held : Promise.resolve());
    return release;
  }

  const failed = (box: Box | undefined | false) => (box ? box.detail : undefined);

  it('persists the reservation and assignment together in a single replacement', async () => {
    const { home, api } = await start();
    const save = vi.spyOn(config, 'writePrivateJson');
    try {
      await provision(api, 'mine', { bot: 'bot-ada', isPrivate: true });
      const file = join(home.path, 'box-placement.json');
      expect(save.mock.calls.filter(([path]) => path === file)).toHaveLength(1);
      const owner = { bot: 'bot-ada', target: { host: 'here', box: 'mine' } };
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ defaultBox: null, assignments: [owner], privateBoxes: [owner], instances: [{ ...owner.target, instanceId: expect.stringMatching(/^setup-/) }] });
    } finally {
      save.mockRestore();
    }
  });

  it('keeps an interrupted private setup visible until the user releases it and retries', async () => {
    const { home, api, daemon, engine } = await start();
    const release = holdDownload(engine);
    const request = { name: 'mine', bot: 'bot-ada', isPrivate: true };
    try {
      await api.call('POST', '/v1/boxes/hosts/here/provision', request);
      await until('the download', async () => (await boxesOf(api))[0]?.detail?.startsWith('Downloading'));
      await daemon.stop();
    } finally {
      release();
    }
    await until('the end of the download', () => engine.asked.some((line) => line.endsWith('/tag')));
    const { api: again } = await startInProcess(home);
    engine.broken = 'offline';
    expect(await boxesOf(again)).toEqual([]);
    expect((await placementOf(again)).privateBoxes).toHaveLength(1);
    engine.broken = null;
    expect(await boxesOf(again)).toMatchObject([{ name: 'mine', state: 'unhealthy', lost: true, privateBot: 'bot-ada', detail: expect.stringContaining('Delete') }]);
    expect(engine.containers.size).toBe(0);
    await expect(again.call('POST', '/v1/boxes/hosts/here/provision', request)).rejects.toThrow('409');
    await expect(again.call('POST', '/v1/boxes/hosts/here/boxes', { name: 'mine' })).rejects.toThrow('409');
    const { instanceId } = await reviewedBox(again, 'mine');
    const requests = engine.asked.length;
    await again.call('DELETE', `/v1/boxes/hosts/here/boxes/mine/instances/${instanceId}`);
    expect(engine.asked.slice(requests).some((line) => line.startsWith('DELETE'))).toBe(false);
    expect(await placementOf(again)).toEqual({ defaultBox: null, assignments: [], privateBoxes: [] });
    expect(await provision(again, 'mine', request)).toMatchObject({ state: 'running', privateBot: 'bot-ada' });
    expect(engine.containers.size).toBe(1);
  });

  it('downloads the image when the host has none, or has one from before Bots could use it', async () => {
    const { engine, api } = await start();
    engine.imageLabels = {};
    engine.published = published;
    expect(await provision(api, 'team')).toMatchObject({ state: 'running' });
    expect(engine.asked.some((line) => line.endsWith('/images/create'))).toBe(true);
  });

  it('shows why a setup failed, and lets the user delete it while the Bot still has it', async () => {
    const { engine, api } = await start();
    engine.failing.add('POST /containers/create?name=');
    const box = await provision(api, 'team', { bot: 'bot-ada' });
    expect(box).toMatchObject({ state: 'unhealthy', lost: true });
    expect(failed(box)).toContain('failed on purpose');
    await api.call('DELETE', '/v1/boxes/hosts/here/boxes/team/instances/' + box?.instanceId);
    expect((await placementOf(api)).assignments).toEqual([]);
    expect(await boxesOf(api)).toEqual([]);
  });

  it.for([1, 2, 4])('downloads the image once for %i concurrent provisions', async count => {
    const { engine, api } = await start();
    engine.hasImage = false;
    engine.published = published;
    const made = await Promise.all(Array.from({ length: count }, (_, i) => provision(api, 'box-' + i)));
    expect(made.map(box => box?.state)).toEqual(Array(count).fill('running'));
    expect(engine.asked.filter((line) => line.endsWith('/images/create'))).toHaveLength(1);
  });

  it('makes no container after the user deleted the computer during its setup', async () => {
    const { engine, api } = await start();
    const release = holdDownload(engine);
    await api.call('POST', '/v1/boxes/hosts/here/provision', { name: 'team', bot: null, isPrivate: false });
    await until('the download', async () => (await boxesOf(api))[0]?.detail?.startsWith('Downloading'));
    await api.call('DELETE', '/v1/boxes/hosts/here/boxes/team/instances/' + (await boxesOf(api))[0]?.instanceId);
    release();
    await until('the end of the download', () => engine.asked.some((line) => line.endsWith('/tag')));
    expect(await boxesOf(api)).toEqual([]);
    expect(engine.containers.size).toBe(0);
  });
});

describe('a server with a token', () => {
  it('reserves the host during a credential write', async () => {
    const home = makeHome();
    const keys = await openKeychain({ home: home.path, backend: 'encrypted-file' });
    const boxes = new BoxHosts({
      home: home.path, source: { image: '', repository: '' }, secrets: { hide: () => {} }, hasBot: () => true,
      openKeychain: async () => keys,
      driverOf: async () => ({ check: async () => {} }) as VmDriver,
    });
    onFileFinished(async () => boxes.close());
    const host = { name: 'lab', address: 'https://pve.invalid:8006/', platform: 'pve', settings: { certificate: 'AA' } } as const;
    await boxes.attach({ ...host, token: 'first-secret' });
    const save = keys.set.bind(keys);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const write = vi.spyOn(keys, 'set').mockImplementationOnce(async (key, value) => {
      await pending;
      await save(key, value);
    });
    const change = boxes.attach({ ...host, token: 'second-secret' });
    try {
      await until('the pending credential write', async () => write.mock.calls.length === 1);
      await expect(boxes.provision('lab', { name: 'demo', bot: null, isPrivate: false })).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.createBox('lab', { name: 'demo' })).rejects.toMatchObject({ kind: 'in_use' });
      await expect(boxes.detach('lab')).rejects.toMatchObject({ kind: 'in_use' });
    } finally {
      release();
      await change;
    }
    expect(await keys.get('box-host:lab')).toBe('second-secret');
  });

  it('keeps the token in the keychain only, and takes a new one when the same host is added again', async () => {
    const seen: string[] = [];
    const home = makeHome();
    const boxes = new BoxHosts({
      home: home.path, source: { image: '', repository: '' }, secrets: { hide: () => {} }, hasBot: () => true,
      openKeychain: () => openKeychain({ home: home.path, backend: 'encrypted-file' }),
      driverOf: async (_, token) => {
        seen.push(await token());
        return { check: async () => {} } as VmDriver;
      },
    });
    onFileFinished(async () => boxes.close());
    const settings = { certificate: 'AA' };
    const host = { name: 'lab', address: 'https://pve.invalid:8006/', platform: 'pve', settings } as const;
    expect(JSON.stringify(await boxes.attach({ ...host, token: 'first-secret' }))).not.toContain('first-secret');
    expect(readFileSync(join(home.path, 'box-hosts.json'), 'utf8')).not.toContain('first-secret');
    await boxes.attach({ ...host, token: 'second-secret' });
    expect(seen.at(-1)).toBe('second-secret');
    expect(await boxes.overview()).toHaveLength(1);
    await expect(boxes.attach({ ...host, address: 'https://other.invalid/', token: 'x' })).rejects.toMatchObject({ kind: 'exists' });
    await boxes.detach('lab');
    await expect((await openKeychain({ home: home.path, backend: 'encrypted-file' })).get('box-host:lab')).resolves.toBeNull();
  });
});

it('a computer that nobody can open serves no Bot', async () => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  await expect(api.call('POST', '/v1/box/calls', {})).rejects.toThrow('404');
  expect(existsSync(home.file('bot-browsers'))).toBe(false);
});
