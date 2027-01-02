import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';
import type { DockerHost } from './docker-host.js';
import { DockerHostProvider } from './docker-provider.js';
import { withMissingBoxes, type Reservations } from './placement.js';
import type { BoxProvider } from './provider.js';
import { BotKey, BoxError, BoxName, type Box, type BoxConnection, type BoxRuntime, type BoxSpec, type HostHealth, type Platform } from './types.js';
import type { PrivateNetwork } from './private-network.js';
import { dockerIn, FAILED_MARK, forgetKeys, makeKeys, userData, type Guest } from './vm-guest.js';

type VmState = 'missing' | 'starting' | 'running' | 'stopped' | 'unhealthy';

/** What a hypervisor does for Skydocked. `create` leaves the VM running, and `guest` throws `not_running` until it has an address. */
export type VmDriver = {
  check(): Promise<void>;
  create(id: string, userData: string): Promise<void>;
  status(id: string): Promise<VmState>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  guest(id: string): Promise<Guest>;
};

const Machine = z.strictObject({
  host: BoxName,
  name: BoxName,
  id: z.string().regex(/^orbit-[a-f0-9]{1,57}$/),
  privateBot: BotKey.optional(),
  step: z.enum(['creating', 'installing', 'ready', 'failed']),
  detail: z.string().optional(),
});
type Machine = z.infer<typeof Machine>;
const MachinesFile = z.strictObject({ machines: z.array(Machine) });

/** Written before a VM is made, so a VM that Skydocked lost sight of can still be deleted. */
export class MachineFile {
  readonly #path: string;
  #machines: readonly Machine[];

  constructor(home: string) {
    this.#path = join(home, 'box-machines.json');
    try {
      this.#machines = existsSync(this.#path) ? MachinesFile.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).machines : [];
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again: ${errorMessage(error)}`);
    }
  }

  on = (host: string) => this.#machines.filter((machine) => machine.host === host);

  put(machine: Machine): void {
    this.#save([...this.#machines.filter(({ id }) => id !== machine.id), machine]);
  }

  remove(id: string): void {
    this.#save(this.#machines.filter((machine) => machine.id !== id));
  }

  #save(machines: readonly Machine[]): void {
    writePrivateJson(this.#path, { machines });
    this.#machines = machines;
  }
}

const POLL_MS = 5_000;
const ADDRESS_WITHIN_MS = 15 * 60_000;
const INSTALL_WITHIN_MS = 45 * 60_000;
const CHECK_KEPT_MS = 60_000;
const LABEL: Record<Exclude<Platform, 'docker'>, string> = { hv: 'Hyper-V', vb: 'VirtualBox', pve: 'Proxmox VE', nas: 'TrueNAS', vs: 'VMware vSphere' };

type Options = {
  host: string;
  platform: Exclude<Platform, 'docker'>;
  home: string;
  driver: () => Promise<VmDriver>;
  machines: MachineFile;
  placements?: () => Reservations;
  repository: string;
  /** The way to the VMs when this host is in another network, and the server that a connector there allows. */
  network?: { network: PrivateNetwork; of: { host: string; port: number } | undefined };
  dockerAt?: (home: string, id: string, guest: Guest) => DockerHost;
  pollMs?: number;
};

/** Every computer is a VM of its own with one box inside, so a box works the same on each platform. */
export class VmHostProvider implements BoxProvider {
  readonly #options: Options;
  readonly #inside = new Map<string, { at: string; docker: DockerHostProvider; host: DockerHost }>();
  readonly #closed = new AbortController();
  #checked = 0;

  constructor(options: Options) {
    this.#options = options;
    for (const machine of this.#all) if (machine.step === 'creating' || machine.step === 'installing') this.#follow(machine, () => this.#resume(machine));
  }

  async health(): Promise<HostHealth> {
    if (Date.now() - this.#checked > CHECK_KEPT_MS) {
      await (await this.#options.driver()).check();
      this.#checked = Date.now();
    }
    return { engine: LABEL[this.#options.platform], hasImage: true, phoneReady: false };
  }

  async listBoxes(): Promise<Box[]> {
    const boxes = await Promise.all(this.#all.map((machine) => this.#view(machine)));
    return withMissingBoxes(boxes, this.#options.placements?.() ?? new Map(),
      'Skydocked has no VM record for this computer. Check the host, then choose Delete to clear its assignments before creating it again.');
  }

  createBox({ name }: BoxSpec, privateBot?: string): Promise<Box> {
    return this.provision(name, privateBot);
  }

  async provision(name: string, privateBot?: string, commitPlacement?: (instanceId: string) => void): Promise<Box> {
    this.#refuseTaken(name);
    await (await this.#options.driver()).check();
    if (this.#closed.signal.aborted) throw new BoxError('missing', 'this host is not attached any more');
    this.#refuseTaken(name);
    const { home, host, platform, repository } = this.#options;
    const machine: Machine = { host, name, id: `orbit-${randomBytes(8).toString('hex')}`, step: 'creating', ...(privateBot !== undefined && { privateBot }) };
    this.#options.machines.put(machine);
    // No keys or VM exist yet. A failed placement must leave the old assignment intact.
    try {
      commitPlacement?.(machine.id);
    } catch (error) {
      this.#options.machines.remove(machine.id);
      throw error;
    }
    this.#follow(machine, async () => {
      const keys = await makeKeys(home, machine.id, this.#options.network?.of);
      const driver = await this.#options.driver();
      await driver.create(machine.id, userData(keys, platform, repository));
      /* A delete that ran meanwhile did not find the VM yet. */
      if (this.#isGone(machine)) return driver.destroy(machine.id);
      await this.#install(machine);
    });
    return this.#view(machine);
  }

  async startBox(name: string): Promise<Box> {
    const machine = this.#ready(name);
    await (await this.#options.driver()).start(machine.id);
    return this.#view(machine);
  }

  async stopBox(name: string): Promise<Box> {
    const machine = this.#ready(name);
    await (await this.#options.driver()).stop(machine.id);
    this.#leave(machine.id);
    return this.#view(machine);
  }

  async destroyBox(name: string, check?: (box: Box | undefined) => void): Promise<void> {
    const machine = this.#all.find((each) => each.name === name);
    if (check) check(machine && await this.#view(machine));
    if (!machine) return;
    /* The setup stops at its next step, because its machine is not the current one any more. */
    this.#options.machines.put({ ...machine, step: 'failed', detail: 'This computer is being deleted.' });
    try {
      await (await this.#options.driver()).destroy(machine.id);
    } catch (error) {
      this.#options.machines.put({ ...machine, step: 'failed', detail: `It could not be deleted: ${errorMessage(error)}` });
      throw error;
    }
    this.#leave(machine.id);
    this.#options.machines.remove(machine.id);
    forgetKeys(this.#options.home, machine.id);
  }

  async status(name: string): Promise<Box> {
    return this.#view(this.#named(name));
  }

  async runtime(name: string, bot: string): Promise<BoxRuntime> {
    const machine = this.#ready(name);
    return this.#reach(machine, (docker) => docker.runtime(name, bot));
  }

  async connectUrl(name: string, bot?: string): Promise<BoxConnection> {
    const machine = this.#ready(name);
    return { ...(await this.#reach(machine, (docker) => docker.connectUrl(name, bot))), phone: null };
  }

  close(): void {
    this.#closed.abort();
    for (const id of [...this.#inside.keys()]) this.#leave(id);
  }

  get #all(): Machine[] {
    return this.#options.machines.on(this.#options.host);
  }

  #refuseTaken(name: string): void {
    if (this.#options.placements?.().has(name) || this.#all.some((machine) => machine.name === name)) throw new BoxError('exists', `there is already a computer named ${name}`);
  }

  #named(name: string): Machine {
    const machine = this.#all.find((each) => each.name === name);
    if (!machine) throw new BoxError('missing', `there is no computer named ${name}`);
    return machine;
  }

  #ready(name: string): Machine {
    const machine = this.#named(name);
    if (machine.step !== 'ready') throw new BoxError('not_running', `${name} is not ready. ${machine.detail ?? 'Skydocked is still setting it up.'}`);
    return machine;
  }

  readonly #isGone = ({ id }: Machine) => this.#all.every((each) => each.id !== id || each.step === 'failed');

  #follow({ id }: Machine, setUp: () => Promise<void>): void {
    setUp().catch((error: unknown) => {
      const current = this.#all.find((each) => each.id === id);
      /* A setup that agentd interrupted goes on after the next start. */
      if (!current || current.step === 'failed' || this.#closed.signal.aborted) return;
      this.#options.machines.put({ ...current, step: 'failed', detail: `Setup failed: ${errorMessage(error)}` });
    });
  }

  #tell({ id }: Machine, change: Pick<Machine, 'step'> & { detail?: string }): void {
    const current = this.#all.find((each) => each.id === id);
    if (!current || current.step === 'failed') throw new BoxError('missing', 'this computer was deleted');
    const { detail: _, ...rest } = current;
    this.#options.machines.put({ ...rest, ...change });
  }

  async #resume(machine: Machine): Promise<void> {
    /* After a restart of Home, its connector needs a moment to come back. */
    const ask = async () => (await this.#options.driver()).status(machine.id);
    await this.#until(machine, ADDRESS_WITHIN_MS, 'the VM server did not answer', () => ask().then(() => true, notYet));
    const state = await ask();
    if (machine.step === 'creating' && state !== 'running') throw new BoxError('engine_failed', 'Skydocked stopped while it made the VM. Delete this computer and create it again.');
    await this.#install(machine);
  }

  async #install(machine: Machine): Promise<void> {
    const driver = await this.#options.driver();
    this.#tell(machine, { step: 'installing', detail: 'The VM is starting' });
    await this.#until(machine, ADDRESS_WITHIN_MS, 'the VM did not get a network address', () => driver.guest(machine.id).then(() => true, notYet));
    this.#tell(machine, { step: 'installing', detail: 'Installing the desktop. This takes about ten minutes.' });
    await this.#until(machine, INSTALL_WITHIN_MS, 'the VM did not finish its installation', () => this.#reach(machine, async (docker, host) => {
      if ((await host.run(['test', '-e', FAILED_MARK, '&&', 'echo', 'failed', '||', 'true'], 20_000)).trim() === 'failed')
        throw new InstallFailed('engine_failed', 'the installation inside the VM failed. Check that the VM can reach the internet, then create the computer again.');
      return (await docker.health()).hasImage;
    }).catch(notInstalledYet));
    this.#tell(machine, { step: 'installing', detail: 'Starting the desktop' });
    await this.#until(machine, ADDRESS_WITHIN_MS, 'the desktop could not be made', () => this.#reach(machine, async (docker) => {
      const made = (await docker.listBoxes()).find(({ name }) => name === machine.name);
      if (!made) await docker.createBox({ name: machine.name }, machine.privateBot);
      else if (made.state === 'stopped') await docker.startBox(machine.name);
      return true;
    }).catch(notYet));
    await this.#until(machine, ADDRESS_WITHIN_MS, 'the desktop did not start', () => this.#reach(machine, async (docker) => (await docker.status(machine.name)).state === 'running').catch(notYet));
    this.#tell(machine, { step: 'ready' });
  }

  async #until(machine: Machine, withinMs: number, problem: string, isDone: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + withinMs;
    while (!(await isDone())) {
      if (this.#isGone(machine)) throw new BoxError('missing', 'this computer was deleted');
      if (Date.now() > deadline) throw new BoxError('engine_failed', `${problem} within ${withinMs / 60_000} minutes`);
      await sleep(this.#options.pollMs ?? POLL_MS, undefined, { signal: this.#closed.signal });
    }
  }

  /** The address of a VM can change each time it starts, so a connection that fails asks for it again. */
  async #reach<Result>({ id }: Machine, work: (docker: DockerHostProvider, host: DockerHost) => Promise<Result>): Promise<Result> {
    const known = this.#inside.get(id);
    if (known) {
      try {
        return await work(known.docker, known.host);
      } catch (error) {
        if (!(error instanceof BoxError) || error.kind !== 'host_unreachable') throw error;
      }
    }
    const guest = await (await this.#options.driver()).guest(id);
    const at = `${guest.via ?? ''} ${guest.hostname}:${guest.port}`;
    let inside = this.#inside.get(id);
    if (inside?.at !== at) {
      this.#leave(id);
      if (this.#closed.signal.aborted) throw new BoxError('missing', 'this host is not attached any more');
      const host = (this.#options.dockerAt ?? ((home, vm, at) => dockerIn(home, vm, at, this.#options.network?.network)))(this.#options.home, id, guest);
      inside = { at, host, docker: new DockerHostProvider(host) };
      this.#inside.set(id, inside);
    }
    return work(inside.docker, inside.host);
  }

  #leave(id: string): void {
    this.#inside.get(id)?.docker.close();
    this.#inside.delete(id);
  }

  async #view(machine: Machine): Promise<Box> {
    const { name, privateBot, step, detail } = machine;
    const box = { name, instanceId: machine.id, ...(privateBot !== undefined && { privateBot }) };
    if (step === 'failed') return { ...box, state: 'unhealthy', lost: true, detail: detail ?? 'Setup failed.' };
    if (step !== 'ready') return { ...box, state: 'starting', detail: detail ?? 'Creating the VM' };
    const state = await (await this.#options.driver()).status(machine.id);
    if (state === 'missing') return { ...box, state: 'unhealthy', lost: true, detail: 'The VM is gone from its host. Delete this computer to remove it from the list.' };
    if (state !== 'running') return { ...box, state };
    try {
      return { ...box, state: (await this.#reach(machine, (docker) => docker.status(name))).state };
    } catch (error) {
      if (!(error instanceof BoxError)) throw error;
      return isWaiting(error) ? { ...box, state: 'starting', detail: 'The VM runs, but its desktop does not answer yet.' } : { ...box, state: 'unhealthy' };
    }
  }
}

/** Nothing gets better by waiting for this one. */
class InstallFailed extends BoxError {}

function notInstalledYet(error: unknown): false {
  if (error instanceof InstallFailed || !(error instanceof BoxError)) throw error;
  return false;
}

const isWaiting = (error: BoxError) => error.kind === 'not_running' || error.kind === 'host_unreachable';

function notYet(error: unknown): false {
  if (!(error instanceof BoxError) || !isWaiting(error)) throw error;
  return false;
}
