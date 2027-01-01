import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { BoxError } from '../src/boxes/types.js';
import { MachineFile, VmHostProvider, type VmDriver } from '../src/boxes/vm-provider.js';
import { seedIso } from '../src/boxes/vm-seed.js';
import { makeHome, onFileFinished, until } from './helpers.js';

const run = promisify(execFile);
const image = process.env.SKYDOCKED_VM_TEST_IMAGE;
const repository = process.env.SKYDOCKED_BOX_SOURCE;

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** Runs each VM with QEMU on this computer, so what a VM does at its first start can be checked without a hypervisor. */
class Qemu implements VmDriver {
  readonly #folder: string;
  readonly #vms = new Map<string, { process: ChildProcess | null; port: number }>();

  constructor(folder: string) {
    this.#folder = folder;
    onFileFinished(async () => {
      for (const id of [...this.#vms.keys()]) await this.destroy(id);
    });
  }

  check = () => Promise.resolve();
  status = async (id: string) => (this.#vms.has(id) ? (this.#vms.get(id)?.process ? 'running' : 'stopped') : 'missing');
  readonly #at = (id: string, name: string) => join(this.#folder, id, name);

  async create(id: string, userData: string) {
    mkdirSync(join(this.#folder, id), { recursive: true });
    await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', image ?? '', this.#at(id, 'disk.qcow2'), '40G']);
    writeFileSync(this.#at(id, 'seed.iso'), seedIso(id, userData));
    this.#vms.set(id, { process: null, port: await freePort() });
    await this.start(id);
  }

  async start(id: string) {
    const vm = this.#vms.get(id);
    if (!vm || vm.process) return;
    const drive = (file: string, more: string) => ['-drive', `file=${this.#at(id, file)},if=virtio,${more}`];
    const child = spawn('qemu-system-x86_64', [
      '-machine', 'q35,accel=kvm', '-cpu', 'host', '-smp', '4', '-m', '6G', '-display', 'none', '-serial', `file:${this.#at(id, 'serial.log')}`,
      ...drive('disk.qcow2', 'cache=unsafe'), ...drive('seed.iso', 'format=raw,readonly=on'),
      '-nic', `user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${vm.port}-:22`,
    ], { stdio: 'inherit' });
    vm.process = child;
    child.once('exit', () => (vm.process = null));
  }

  async stop(id: string) {
    this.#vms.get(id)?.process?.kill();
    await until('the VM to stop', async () => (await this.status(id)) !== 'running');
  }

  async destroy(id: string) {
    await this.stop(id);
    this.#vms.delete(id);
    rmSync(join(this.#folder, id), { recursive: true, force: true });
  }

  async guest(id: string) {
    const vm = this.#vms.get(id);
    if (!vm?.process) throw new BoxError('not_running', 'the VM is off');
    return { hostname: '127.0.0.1', port: vm.port };
  }
}

/** Takes about ten minutes, and needs KVM, a Debian 13 cloud image and the source to build: `SKYDOCKED_VM_TEST_IMAGE=debian-13-genericcloud-amd64.qcow2 SKYDOCKED_BOX_SOURCE=https://github.com/l0cky12/grok-bot-clone.git#main npx vitest run test/vm-live.test.ts` */
describe.skipIf(!image || !repository)('a new VM', () => {
  it('sets itself up, runs a box that only its own keys reach, and has it again after a restart', { timeout: 60 * 60_000 }, async () => {
    const { path: home } = makeHome();
    const driver = new Qemu(process.env.SKYDOCKED_VM_TEST_FOLDER ?? join(home, 'vms'));
    const machines = new MachineFile(home);
    const provider = new VmHostProvider({ host: 'qemu', platform: 'pve', home, machines, repository: repository ?? '', driver: () => Promise.resolve(driver) });
    onFileFinished(async () => provider.close());
    const settled = async () => {
      let last = '';
      return until('the computer to run', async () => {
        const box = await provider.status('research');
        if (box.detail !== undefined && box.detail !== last) console.log(new Date().toISOString(), (last = box.detail));
        return box.state !== 'starting' && box;
      }, 55 * 60_000);
    };
    const { instanceId } = await provider.provision('research', 'bot-ada');
    expect(await settled()).toEqual({ name: 'research', instanceId, state: 'running', privateBot: 'bot-ada' });

    const write = async (tool: string, input: unknown) => {
      const { url, token, port } = await provider.runtime('research', 'bot-ada');
      return new ApiClient(url, token, port).call<{ status: string; output: string }>('POST', '/v1/box/calls', { bot: 'bot-ada', session: 'session', callId: 'call', tool, input });
    };
    expect(await write('write_file', { path: 'plan.txt', content: 'nine' })).toMatchObject({ status: 'ok' });
    expect(await write('run_command', { program: 'cat', args: ['plan.txt'] })).toMatchObject({ status: 'ok', output: expect.stringContaining('nine') as string });
    expect(await write('browser_open', { url: 'https://example.com/' })).toMatchObject({ status: 'ok', output: expect.stringContaining('Example Domain') as string });
    await expect(provider.runtime('research', 'bot-ben')).rejects.toMatchObject({ kind: 'host_denied' });

    await provider.stopBox('research');
    expect(await provider.status('research')).toMatchObject({ state: 'stopped' });
    await provider.startBox('research');
    expect(await settled()).toMatchObject({ state: 'running' });
    expect(await write('read_file', { path: 'plan.txt' })).toMatchObject({ output: expect.stringContaining('nine') as string });

    await provider.destroyBox('research');
    expect(await provider.listBoxes()).toEqual([]);
  });
});
