import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHostAddress } from '../src/boxes/address.js';
import { DockerHost } from '../src/boxes/docker-host.js';
import { DockerHostProvider } from '../src/boxes/docker-provider.js';
import type { HostView } from '../src/boxes/hosts.js';
import { isValidTicket, signTicket } from '../src/boxes/ticket.js';
import { Tunnel } from '../src/boxes/tunnel.js';
import type { BoxConnection } from '../src/boxes/types.js';
import { boxProviderContract } from './box-contract.js';
import { DockerEngine } from './docker-engine.js';
import { makeHome, onFileFinished, root, startInProcess } from './helpers.js';

async function startEngine(): Promise<DockerEngine> {
  const engine = await DockerEngine.start();
  onFileFinished(engine.close);
  return engine;
}

function providerAt(address: string): DockerHostProvider {
  const parsed = parseHostAddress(address);
  if (!parsed) throw new Error(`cannot parse ${address}`);
  return new DockerHostProvider(new DockerHost(parsed, tmpdir(), [process.execPath, join(root, 'test/stub-ssh.mjs')]));
}

function installStubSsh(env: Record<string, string>): void {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

describe('a Docker host at a local socket', () => {
  boxProviderContract(async () => providerAt((await startEngine()).address));
});

describe('a Docker host through ssh', () => {
  boxProviderContract(async () => {
    installStubSsh({ STUB_DOCKER_SOCKET: (await startEngine()).socket });
    return providerAt('ssh://skydocked@box-host');
  });
});

describe('the Docker driver', () => {
  let engine: DockerEngine;
  let provider: DockerHostProvider;
  const probes = () => [...engine.containers.values()].filter(({ spec }) => 'orbit.probe' in spec.Labels).map(({ id }) => id);
  beforeEach(async () => {
    engine = await startEngine();
    provider = providerAt(engine.address);
    return () => provider.close();
  });

  it('gives a box no capability, its own volumes and a network where boxes cannot reach each other', async () => {
    await provider.createBox({ name: 'research' });
    await provider.createBox({ name: 'mail' });
    const [first, second] = [...engine.containers.values()].map(({ spec }) => spec);
    expect(first?.HostConfig).toMatchObject({ CapDrop: ['ALL'], NetworkMode: 'orbit-boxes' });
    expect(first?.HostConfig.SecurityOpt).toContain('no-new-privileges');
    expect(engine.networks.get('orbit-boxes')).toMatchObject({ Options: { 'com.docker.network.bridge.enable_icc': 'false' } });
    expect(engine.volumes.size).toBe(4);
    expect(first?.Env[0]).not.toBe(second?.Env[0]);
  });

  it('uncovers /proc for the sandbox of a Bot, and keeps every other cover of the engine', async () => {
    await provider.createBox({ name: 'research' });
    expect(engine.only().spec.HostConfig).toMatchObject({ MaskedPaths: ['/sys/firmware', '/sys/devices/system/cpu/cpu0/thermal_throttle'], ReadonlyPaths: [] });
  });

  it('makes a box even when the engine keeps the container that showed the covers, and never deletes one from before', async () => {
    engine.add('copy-with-files', { Labels: { 'orbit.probe': 'mail' } }, 'created');
    engine.failing.add('DELETE /containers/');
    expect(await provider.createBox({ name: 'research' })).toMatchObject({ state: 'running' });
    engine.failing.clear();
    const kept = probes();
    expect(kept).toHaveLength(2);
    expect(engine.volumes.size).toBe(2);
    await provider.createBox({ name: 'mail' });
    await provider.destroyBox('research');
    expect(probes()).toEqual(kept);
    expect(await provider.listBoxes()).toMatchObject([{ name: 'mail', state: 'running' }]);
  });

  it.for([
    ['makes', { state: 'running' }, { kind: 'exists' }],
    ['fails to make', { kind: 'engine_failed' }, { state: 'running' }],
  ] as const)('can still read the covers when another computer %s the same box meanwhile', async ([, theirs, ours]) => {
    const other = providerAt(engine.address);
    const create = (from: DockerHostProvider) => from.createBox({ name: 'research' }).catch((error: unknown) => error);
    let otherResult: unknown;
    engine.before = async (request) => {
      if (!/\/containers\/[^/]+\/json$/.test(request)) return;
      engine.before = async () => {};
      if ('kind' in theirs) engine.failing.add('POST /containers/create');
      otherResult = await create(other);
      engine.failing.clear();
    };
    const result = await create(provider);
    expect(otherResult).toMatchObject(theirs);
    expect(result).toMatchObject(ours);
    expect(engine.only().name).toBe('skydocked-box-research');
  });

  it('refuses a background setup while the direct create route is making that box', async () => {
    let duplicate: unknown;
    engine.before = async (request) => {
      if (!/\/containers\/[^/]+\/json$/.test(request)) return;
      engine.before = async () => {};
      duplicate = await provider.provision('research').catch((error: unknown) => error);
    };
    await provider.createBox({ name: 'research' });
    expect(duplicate).toMatchObject({ kind: 'exists' });
    expect(engine.only().name).toBe('skydocked-box-research');
  });

  it('leaves no files behind when the engine made that container and its answer is lost', async () => {
    engine.losing.add('POST /containers/create');
    await expect(provider.createBox({ name: 'research' })).rejects.toMatchObject({ kind: 'host_unreachable' });
    expect(probes()).toHaveLength(1);
    expect(engine.volumes.size).toBe(0);
    engine.losing.clear();
    expect(await provider.createBox({ name: 'research' })).toMatchObject({ state: 'running' });
  });

  it('publishes a box to the host alone unless the host names its Tailscale address', async () => {
    engine.labels = ['orbit.publish=0.0.0.0', 'orbit.publish=192.168.1.20'];
    await provider.createBox({ name: 'private' });
    expect(engine.only().spec.HostConfig.PortBindings).toEqual({ '7720/tcp': [{ HostIp: '127.0.0.1', HostPort: '7720' }] });
    expect((await provider.connectUrl('private')).phone).toBeNull();
    await provider.destroyBox('private');

    engine.labels = ['orbit.publish=100.101.102.103'];
    expect(await provider.health()).toMatchObject({ phoneReady: true });
    await provider.createBox({ name: 'shared' });
    expect(engine.only().spec.HostConfig.PortBindings['7720/tcp']?.map(({ HostIp }) => HostIp)).toEqual(['127.0.0.1', '100.101.102.103']);
    const { phone } = await provider.connectUrl('shared');
    expect(phone).toEqual({ address: 'http://100.101.102.103:7720', token: engine.only().spec.Env[0]?.replace('ORBIT_BOX_TOKEN=', '') });
  });

  it('takes the next port when another program holds one, and leaves no container behind', async () => {
    engine.busyPorts.add('7720').add('7721');
    await provider.createBox({ name: 'busy' });
    expect(Object.keys(engine.only().spec.HostConfig.PortBindings)).toEqual(['7722/tcp']);
  });

  it('leaves the box alone that another computer made again while the first one failed to start', async () => {
    const other = providerAt(engine.address);
    engine.before = async (request) => {
      if (!request.endsWith('/start')) return;
      engine.before = async () => {};
      await other.destroyBox('shared');
      await other.createBox({ name: 'shared' });
    };
    await expect(provider.createBox({ name: 'shared' })).rejects.toMatchObject({ kind: 'engine_failed' });
    expect(await other.status('shared')).toMatchObject({ state: 'running' });
    expect([...engine.volumes.keys()].sort()).toEqual(engine.only().spec.HostConfig.Mounts.map(({ Source }) => Source).sort());
  });

  it('names the reason that a box did not start, even when it cannot clean up', async () => {
    engine.failing.add('POST /containers/create?name=skydocked-box-').add('DELETE /volumes/');
    await expect(provider.createBox({ name: 'stuck' })).rejects.toMatchObject({ message: expect.stringContaining('it failed on purpose') });
    expect(engine.asked.filter((line) => line.startsWith('DELETE /v1.41/volumes/'))).toHaveLength(2);
  });

  it('says so when no port is free', async () => {
    for (let port = 7720; port <= 7819; port++) engine.busyPorts.add(String(port));
    await expect(provider.createBox({ name: 'late' })).rejects.toMatchObject({ kind: 'no_free_port' });
    expect(engine.containers.size).toBe(0);
    expect(engine.volumes.size).toBe(0);
  });

  it('deletes and reuses only the volumes that it made for a box', async () => {
    engine.volumes.set('skydocked-box-diary-home', {}).set('skydocked-box-diary-workspace', {});
    await provider.createBox({ name: 'diary' });
    expect(engine.only().spec.HostConfig.Mounts.map(({ Source }) => Source)).not.toContain('skydocked-box-diary-home');
    engine.volumes.set('other-profile', { 'orbit.box': 'diary' });
    await provider.destroyBox('diary');
    expect([...engine.volumes.keys()]).toEqual(['skydocked-box-diary-home', 'skydocked-box-diary-workspace', 'other-profile']);
  });

  it('deletes what an interrupted delete left behind before it makes the box again', async () => {
    engine.volumes.set('left-behind', { 'orbit.box': 'diary' });
    await provider.createBox({ name: 'diary' });
    expect([...engine.volumes.keys()]).not.toContain('left-behind');
  });

  it('refuses a network of the same name where boxes could reach each other', async () => {
    engine.networks.set('orbit-boxes', { Driver: 'bridge', Options: {} });
    await expect(provider.createBox({ name: 'open' })).rejects.toMatchObject({ kind: 'engine_failed', message: expect.stringContaining('docker network rm orbit-boxes') });
    expect(engine.containers.size).toBe(0);
  });

  it('explains missing network isolation without suggesting the Docker safety override', async () => {
    engine.broken = 'cannot restrict inter-container communication: stat /proc/sys/net/bridge/bridge-nf-call-iptables: no such file or directory: set environment variable DOCKER_IGNORE_BR_NETFILTER_ERROR=1 to ignore';
    await expect(provider.createBox({ name: 'isolated' })).rejects.toThrow('Ask the Docker host administrator to enable bridge filtering');
    expect(engine.containers.size).toBe(0);
  });

  it('speaks a newer API to an engine that refuses the old one', async () => {
    engine.oldestApi = 44;
    expect(await provider.health()).toMatchObject({ hasImage: true });
    engine.oldestApi = 45;
    expect(await provider.health()).toMatchObject({ hasImage: true });
  });

  it('says so when the host has no image', async () => {
    engine.hasImage = false;
    expect(await provider.health()).toMatchObject({ hasImage: false });
    await expect(provider.createBox({ name: 'early' })).rejects.toMatchObject({ kind: 'image_missing' });
  });

  it('says so when the image goes away while it makes a box', async () => {
    engine.before = async (request) => {
      if (request.endsWith('/containers/create')) engine.hasImage = false;
    };
    await expect(provider.createBox({ name: 'early' })).rejects.toMatchObject({ kind: 'image_missing' });
  });

  it('reads the health of a box', async () => {
    engine.nextHealth = 'health: starting';
    expect(await provider.createBox({ name: 'slow' })).toMatchObject({ state: 'starting' });
    await expect(provider.connectUrl('slow')).rejects.toMatchObject({ kind: 'not_running' });
    engine.only().health = 'unhealthy';
    expect(await provider.status('slow')).toMatchObject({ state: 'unhealthy' });
  });

  it('controls and destroys a container that has the name from before the rename', async () => {
    await provider.createBox({ name: 'research' });
    engine.only().name = 'orbit-box-research';
    expect(await provider.listBoxes()).toMatchObject([{ name: 'research', state: 'running' }]);
    await expect(provider.createBox({ name: 'research' })).rejects.toMatchObject({ kind: 'exists' });
    expect(await provider.stopBox('research')).toMatchObject({ state: 'stopped' });
    await provider.destroyBox('research');
    expect([engine.containers.size, engine.volumes.size]).toEqual([0, 0]);
  });

  it('never touches a container that Skydocked did not create', async () => {
    engine.add('database', { Labels: { app: 'postgres' } });
    engine.add('skydocked-box-lookalike', {});
    expect(await provider.listBoxes()).toEqual([]);
    await expect(provider.stopBox('lookalike')).rejects.toMatchObject({ kind: 'missing' });
    await provider.destroyBox('lookalike');
    expect(engine.containers.size).toBe(2);
  });

  it('reports an answer that it cannot read as a failure of the host', async () => {
    engine.add('odd', { Labels: { 'orbit.box': 'odd' } });
    await expect(provider.listBoxes()).rejects.toMatchObject({ kind: 'engine_failed' });
  });

  it('repeats the reason when Docker refuses', async () => {
    engine.broken = 'no space left on device';
    await expect(provider.health()).rejects.toMatchObject({ kind: 'engine_failed', message: expect.stringContaining('no space left on device') });
  });

  it('says so when nothing listens at the socket', async () => {
    await expect(providerAt('unix:///run/no-docker-here.sock').health()).rejects.toMatchObject({ kind: 'host_unreachable' });
  });
});

describe('ssh', () => {
  it.for([
    ['unknown-host', 'host_denied', 'does not trust the key'],
    ['no-key', 'host_denied', 'refused your SSH key'],
    ['no-group', 'host_denied', 'docker group'],
    ['no-docker', 'host_unreachable', 'Docker is not installed'],
    ['offline', 'host_unreachable', 'No route to host'],
  ] as const)('explains the failure of %s', async ([host, kind, reason]) => {
    installStubSsh({});
    await expect(providerAt(`ssh://skydocked@${host}`).health()).rejects.toMatchObject({ kind, message: expect.stringContaining(reason) });
  });

  it('leads the desktop address through ssh to the port of the box', async () => {
    const box = createServer((request, response) => void response.end(`the box got ${request.url}`));
    await once(box.listen(0, '127.0.0.1'), 'listening');
    onFileFinished(async () => void box.close());
    installStubSsh({ STUB_DOCKER_SOCKET: (await startEngine()).socket, STUB_FAR_PORT: String((box.address() as AddressInfo).port) });
    const provider = providerAt('ssh://skydocked@box-host:2222');
    await provider.createBox({ name: 'far' });
    const { desktopUrl } = await provider.connectUrl('far');
    expect(await (await fetch(desktopUrl)).text()).toBe('the box got /desktop/vnc.html');
    provider.close();
    await expect(fetch(desktopUrl)).rejects.toThrow();
  });

  it('opens no tunnel for a host that was detached in the meantime', async () => {
    installStubSsh({ STUB_DOCKER_SOCKET: (await startEngine()).socket });
    const provider = providerAt('ssh://skydocked@box-host');
    await provider.createBox({ name: 'late' });
    const connecting = provider.connectUrl('late');
    provider.close();
    await expect(connecting).rejects.toMatchObject({ kind: 'missing' });
  });

  it('follows a box that another computer made again on another port', async () => {
    installStubSsh({ STUB_DOCKER_SOCKET: (await startEngine()).socket });
    const [here, there] = [providerAt('ssh://skydocked@box-host'), providerAt('ssh://skydocked@box-host')];
    await here.createBox({ name: 'moving' });
    const before = await here.connectUrl('moving');
    await there.destroyBox('moving');
    await there.createBox({ name: 'takes-the-port' });
    await there.createBox({ name: 'moving' });
    const after = await here.connectUrl('moving');
    expect(new URL(after.desktopUrl).origin).not.toBe(new URL(before.desktopUrl).origin);
    here.close();
  });
});

describe('a tunnel', () => {
  it('that closes while it opens says so', async () => {
    const tunnel = new Tunnel(() => new PassThrough());
    const opening = tunnel.open();
    tunnel.close();
    await expect(opening).rejects.toMatchObject({ kind: 'missing' });
  });
});

describe('a desktop ticket', () => {
  afterEach(() => void vi.useRealTimers());

  it('opens the desktop of its own box for 10 minutes', () => {
    vi.useFakeTimers();
    const ticket = signTicket('the token of this box');
    expect(isValidTicket('the token of this box', ticket)).toBe(true);
    expect(isValidTicket('the token of another box', ticket)).toBe(false);
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(isValidTicket('the token of this box', ticket)).toBe(false);
  });

  it('cannot be stretched or made up', () => {
    const [expires, proof] = signTicket('token').split('.');
    for (const forged of [`${Number(expires) + 60_000}.${proof}`, `${expires}.${'0'.repeat(64)}`, `${expires}.`, `.${proof}`, ''])
      expect(isValidTicket('token', forged)).toBe(false);
  });
});

describe('host addresses', () => {
  it.for(['tcp://10.0.0.5:2375', 'http://10.0.0.5', 'ssh://-oProxyCommand=evil', 'ssh://skydocked@-host', 'ssh://skydocked@host/run/docker.sock', 'ssh://a b', 'unix://relative.sock', ''])('refuses "%s"', (address) => {
    expect(parseHostAddress(address)).toBeNull();
  });

  it('reads a socket, and an ssh target with or without a user and a port', () => {
    expect(parseHostAddress('unix:///var/run/docker.sock')).toEqual({ kind: 'unix', path: '/var/run/docker.sock' });
    expect(parseHostAddress('ssh://skydocked@100.101.102.103:2222')).toEqual({ kind: 'ssh', target: 'skydocked@100.101.102.103', port: '2222' });
    expect(parseHostAddress('ssh://box-host')).toEqual({ kind: 'ssh', target: 'box-host', port: null });
  });
});

describe('the boxes API', () => {
  const overview = async (api: { call<T>(method: string, path: string): Promise<T> }) => (await api.call<{ hosts: HostView[] }>('GET', '/v1/boxes')).hosts;

  it('refuses a stale confirmation even when the replacement predates the first delete lookup', async () => {
    const engine = await startEngine();
    const first = await startInProcess(makeHome());
    const other = await startInProcess(makeHome());
    const host = '/v1/boxes/hosts/lab';
    const box = host + '/boxes/research';
    for (const { api } of [first, other]) await api.call('POST', '/v1/boxes/hosts', { name: 'lab', address: engine.address });
    await first.api.call('POST', host + '/boxes', { name: 'research' });
    const listed = (await overview(first.api))[0]?.boxes[0];
    const original = engine.only().id;
    expect(listed?.instanceId).toBe(original);
    await other.api.call('DELETE', box + '/instances/' + original);
    await other.api.call('POST', host + '/boxes', { name: 'research' });
    const replacement = engine.only().id;
    const volumes = [...engine.volumes.keys()];
    for (const path of [box, box + '/instances/' + listed?.instanceId, box + '/instances/missing']) {
      await expect(first.api.call('DELETE', path)).rejects.toThrow('409');
      expect(engine.only().id).toBe(replacement);
      expect([...engine.volumes.keys()]).toEqual(volumes);
    }
    await first.api.call('DELETE', box + '/instances/' + replacement);
    expect(engine.containers.size + engine.volumes.size).toBe(0);
  });

  it('attaches a host, runs a box through its life, and detaches the host', async () => {
    const engine = await startEngine();
    engine.labels = ['orbit.publish=100.101.102.103'];
    const { api } = await startInProcess(makeHome());
    expect(await overview(api)).toEqual([]);
    await api.call('POST', '/v1/boxes/hosts', { name: 'homelab', address: engine.address });
    await api.call('POST', '/v1/boxes/hosts/homelab/boxes', { name: 'research' });

    const box = '/v1/boxes/hosts/homelab/boxes/research';
    const { connection } = await api.call<{ connection: BoxConnection }>('POST', `${box}/connect`);
    const token = connection.phone?.token ?? '';
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(connection.desktopUrl).not.toContain(token);

    const hosts = await overview(api);
    expect(hosts).toMatchObject([{ name: 'homelab', status: { state: 'ready', engine: '29.0.0', hasImage: true, phoneReady: true }, boxes: [{ name: 'research', state: 'running' }] }]);
    expect(JSON.stringify(hosts)).not.toContain(token);

    expect(await api.call('POST', `${box}/stop`)).toMatchObject({ box: { state: 'stopped' } });
    await expect(api.call('POST', `${box}/connect`)).rejects.toThrow('409');
    expect(await api.call('POST', `${box}/start`)).toMatchObject({ box: { state: 'running' } });
    expect(await api.call('GET', box)).toMatchObject({ box: { state: 'running' } });

    await api.call('DELETE', '/v1/boxes/hosts/homelab');
    expect(await overview(api)).toEqual([]);
    expect(engine.only().state).toBe('running');
    await api.call('POST', '/v1/boxes/hosts', { name: 'again', address: engine.address });
    await api.call('DELETE', '/v1/boxes/hosts/again/boxes/research/instances/' + hosts[0]?.boxes[0]?.instanceId);
    expect(engine.volumes.size).toBe(0);
  });

  it('remembers its hosts after a restart, and shows one that is off without hiding the others', async () => {
    const [on, off] = [await startEngine(), await startEngine()];
    const home = makeHome();
    const first = await startInProcess(home);
    await first.api.call('POST', '/v1/boxes/hosts', { name: 'on', address: on.address });
    await first.api.call('POST', '/v1/boxes/hosts', { name: 'off', address: off.address });
    await first.daemon.stop();
    await off.close();
    const { api } = await startInProcess(home);
    expect(await overview(api)).toMatchObject([
      { name: 'on', status: { state: 'ready' } },
      { name: 'off', status: { state: 'error', kind: 'host_unreachable' }, boxes: [] },
    ]);
  });

  it('refuses a host that does not answer, a second host with one name, and names that are paths', async () => {
    const engine = await startEngine();
    const { api } = await startInProcess(makeHome());
    await expect(api.call('POST', '/v1/boxes/hosts', { name: 'gone', address: 'unix:///run/no-docker-here.sock' })).rejects.toThrow('502');
    await expect(api.call('POST', '/v1/boxes/hosts', { name: 'open', address: 'tcp://10.0.0.5:2375' })).rejects.toThrow('400');
    expect(await overview(api)).toEqual([]);
    await api.call('POST', '/v1/boxes/hosts', { name: 'homelab', address: engine.address });
    await expect(api.call('POST', '/v1/boxes/hosts', { name: 'homelab', address: engine.address })).rejects.toThrow('409');
    await expect(api.call('GET', '/v1/boxes/hosts/other/boxes/research')).rejects.toThrow('404');
    const before = engine.asked.length;
    await expect(api.call('DELETE', `/v1/boxes/hosts/homelab/boxes/${encodeURIComponent('../containers/x')}`)).rejects.toThrow('400');
    expect(engine.asked.length).toBe(before);
  });
});
