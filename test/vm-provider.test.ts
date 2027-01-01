import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockerHost } from '../src/boxes/docker-host.js';
import { BoxError } from '../src/boxes/types.js';
import { dockerIn } from '../src/boxes/vm-guest.js';
import { MachineFile, VmHostProvider, type VmDriver } from '../src/boxes/vm-provider.js';
import { boxProviderContract } from './box-contract.js';
import { DockerEngine } from './docker-engine.js';
import { makeHome, onFileFinished, root, until } from './helpers.js';

/** A hypervisor whose VMs all have the same Docker inside. */
class Hypervisor implements VmDriver {
  readonly vms = new Map<string, { state: 'running' | 'stopped'; userData: string }>();
  hasAddress = true;
  refuses: string | null = null;
  creating: Promise<void> = Promise.resolve();
  asked = 0;

  check = async () => {
    if (this.refuses !== null) throw new BoxError('host_denied', this.refuses);
  };
  create = async (id: string, userData: string) => {
    this.asked++;
    await this.creating;
    this.vms.set(id, { state: 'running', userData });
  };
  unreachable = 0;
  status = async (id: string) => {
    if (this.unreachable > 0 && this.unreachable--) throw new BoxError('host_unreachable', 'no connector yet');
    return this.vms.get(id)?.state ?? 'missing';
  };
  start = async (id: string) => this.#set(id, 'running');
  stop = async (id: string) => this.#set(id, 'stopped');
  destroy = async (id: string) => void this.vms.delete(id);
  guest = async (id: string) => {
    if (this.vms.get(id)?.state !== 'running' || !this.hasAddress) throw new BoxError('not_running', 'the VM has no address yet');
    return { hostname: '192.0.2.10', port: 22 };
  };
  #set(id: string, state: 'running' | 'stopped') {
    const vm = this.vms.get(id);
    if (vm) vm.state = state;
  }
}

async function start(hypervisor = new Hypervisor(), home = makeHome().path) {
  const engine = await DockerEngine.start();
  onFileFinished(engine.close);
  vi.stubEnv('STUB_DOCKER_SOCKET', engine.socket);
  const open = () => {
    const provider = new VmHostProvider({
      host: 'lab', platform: 'pve', home, machines: new MachineFile(home), repository: 'https://example.com/source.git#main', pollMs: 10,
      driver: () => Promise.resolve(hypervisor),
      dockerAt: () => new DockerHost({ kind: 'ssh', target: 'skydocked@vm', port: null }, '', [process.execPath, join(root, 'test/stub-ssh.mjs')]),
    });
    onFileFinished(async () => provider.close());
    return provider;
  };
  return { engine, hypervisor, home, provider: open(), open };
}
const only = <T>(values: Iterable<T>): T => {
  const [value, ...others] = values;
  if (value === undefined || others.length > 0) throw new Error('expected exactly one');
  return value;
};
const settled = (provider: VmHostProvider, name: string) =>
  until(`${name} to be set up`, async () => {
    const box = await provider.status(name);
    return box.state !== 'starting' && box;
  });

describe('a host of virtual machines keeps the contract', () => {
  boxProviderContract(async () => (await start()).provider);
});

describe('a host of virtual machines', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it('makes a VM, sets it up with keys of its own, and runs one box in it', async () => {
    const { engine, hypervisor, home, provider } = await start();
    expect(await provider.provision('research', 'bot-ada')).toEqual({ name: 'research', instanceId: expect.any(String), state: 'starting', privateBot: 'bot-ada', detail: 'Creating the VM' });
    expect(await settled(provider, 'research')).toEqual({ name: 'research', instanceId: expect.any(String), state: 'running', privateBot: 'bot-ada' });
    const [id, { userData }] = only(hypervisor.vms);
    const publicKey = readFileSync(join(home, 'box-keys', id, 'user.pub'), 'utf8').trim();
    expect(userData).toContain(publicKey);
    expect(userData).toContain("git clone --quiet --depth 1 --branch 'main' 'https://example.com/source.git'");
    expect(readFileSync(join(home, 'box-keys', id, 'known_hosts'), 'utf8')).toMatch(new RegExp(`^${id} ssh-ed25519 `));
    expect(existsSync(join(home, 'box-keys', id, 'host'))).toBe(false);
    expect(engine.only().spec.Labels).toMatchObject({ 'orbit.box': 'research', 'orbit.owner': 'bot-ada' });
    await expect(provider.runtime('research', 'bot-ben')).rejects.toMatchObject({ kind: 'host_denied' });

    await provider.destroyBox('research');
    expect(hypervisor.vms.size).toBe(0);
    expect(existsSync(join(home, 'box-keys', id))).toBe(false);
  });

  it('goes on with a setup that agentd interrupted', async () => {
    const { hypervisor, provider, open } = await start();
    hypervisor.hasAddress = false;
    await provider.provision('research');
    await until('the VM to start', async () => (await provider.status('research')).detail === 'The VM is starting');
    provider.close();
    hypervisor.hasAddress = true;
    hypervisor.unreachable = 2;
    expect(await settled(open(), 'research')).toMatchObject({ state: 'running' });
    expect(hypervisor.vms.size).toBe(1);
  });

  it('starts a desktop that was made just before the connection broke', async () => {
    const { engine, provider } = await start();
    engine.losing.add('POST /containers/create?name=');
    await provider.provision('research');
    await until('the container', () => [...engine.containers.values()].some(({ name }) => name));
    engine.losing.clear();
    expect(await settled(provider, 'research')).toMatchObject({ state: 'running' });
    expect(engine.containers.size).toBe(1);
  });

  it('deletes the VM that was still being made when the user deleted the computer', async () => {
    const { hypervisor, provider } = await start();
    let release = () => {};
    let isDestroyed = false;
    hypervisor.creating = new Promise((resolve) => (release = resolve));
    await provider.provision('research');
    await until('the host to make the VM', () => hypervisor.asked === 1);
    await provider.destroyBox('research');
    const { destroy } = hypervisor;
    hypervisor.destroy = async (id) => {
      await destroy(id);
      isDestroyed = true;
    };
    release();
    await until('the VM to be deleted', () => isDestroyed);
    expect(hypervisor.vms.size).toBe(0);
    expect(await provider.listBoxes()).toEqual([]);
  });

  it('tells when the installation failed, when the VM is gone, and when the host refuses', async () => {
    const { hypervisor, provider } = await start();
    vi.stubEnv('STUB_SAYS', 'failed');
    await provider.provision('broken');
    expect(await settled(provider, 'broken')).toMatchObject({ state: 'unhealthy', lost: true, detail: expect.stringContaining('installation inside the VM failed') as string });
    vi.stubEnv('STUB_SAYS', '');
    await provider.destroyBox('broken');

    await provider.provision('research');
    await settled(provider, 'research');
    hypervisor.vms.clear();
    expect(await provider.status('research')).toMatchObject({ state: 'unhealthy', lost: true });

    hypervisor.refuses = 'the token is wrong';
    await expect(provider.provision('another')).rejects.toMatchObject({ kind: 'host_denied' });
    expect((await provider.listBoxes()).map(({ name }) => name)).toEqual(['research']);
  });
});

it.skipIf(process.platform === 'win32')('reaches a VM on the private network of a remote host through that host', async () => {
  const folder = makeHome().path;
  const asked = join(folder, 'asked');
  /* Does what ssh does with a ProxyCommand: the shell runs it, with the address of the VM filled in. */
  writeFileSync(join(folder, 'ssh'), `#!/bin/sh
for word; do
  case "$word" in ProxyCommand=*) exec sh -c "$(echo "\${word#ProxyCommand=}" | sed 's/%h/127.0.0.1/; s/%p/2201/')";; esac
done
echo "$@" > '${asked}'
echo 'ssh: connect to host lab port 2222: No route to host' >&2
exit 255
`, { mode: 0o755 });
  vi.stubEnv('PATH', `${folder}:${process.env.PATH}`);
  const docker = dockerIn(folder, 'skydocked-1', { hostname: '127.0.0.1', port: 2201, via: 'ssh://me@lab.example:2222' });
  await expect(docker.run(['true'], 5_000)).rejects.toMatchObject({ kind: 'host_unreachable' });
  expect(readFileSync(asked, 'utf8').trim()).toBe('-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=6 -p 2222 -W [127.0.0.1]:2201 me@lab.example');
  vi.unstubAllEnvs();
});
