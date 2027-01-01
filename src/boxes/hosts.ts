import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../config.js';
import type { Keychain } from '../keychain.js';
import { errorMessage } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { parseHostAddress } from './address.js';
import { desktopVm } from './desktop-vm.js';
import { DockerHost } from './docker-host.js';
import { DockerHostProvider, type ImageSource } from './docker-provider.js';
import { isSameTarget, PlacementFile } from './placement.js';
import type { PrivateNetwork } from './private-network.js';
import type { BoxProvider } from './provider.js';
import { serverVm } from './server-vm.js';
import { unknownCertificate } from './server-vm-tls.js';
import { BoxError, BoxHost, type Box, type BoxConnection, type BoxProblem, type BoxRuntime, type BoxSpec, type HostHealth, type NewHost, type Placement, type Provision, type ReviewedTarget, type Target } from './types.js';
import { MachineFile, VmHostProvider, type VmDriver } from './vm-provider.js';

const HostsFile = z.strictObject({ hosts: z.array(BoxHost) });

export type HostView = BoxHost & {
  status: ({ state: 'ready' } & HostHealth) | { state: 'error'; kind: BoxProblem; message: string };
  boxes: Box[];
};

type Change = { kind: 'create'; owner: string | null } | { kind: 'delete' | 'assign' };
type Attached = { host: BoxHost; provider: BoxProvider };
export type ReadToken = () => Promise<string>;

type Options = {
  home: string;
  source: ImageSource;
  secrets: Pick<Secrets, 'hide'>;
  openKeychain: () => Promise<Keychain>;
  /** A Bot that was deleted does not hold on to its computer. */
  hasBot: (bot: string) => boolean;
  driverOf?: (host: BoxHost, token: ReadToken, home: string, network?: PrivateNetwork) => Promise<VmDriver>;
  /** Set when this daemon runs in the cloud, where every host is in the network of its owner. */
  network?: PrivateNetwork | undefined;
};

const needsToken = ({ platform }: BoxHost) => platform === 'pve' || platform === 'nas' || platform === 'vs';
const serverAt = (address: string) => {
  const { hostname, port } = new URL(address);
  return { host: hostname.replace(/^\[|\]$/g, ''), port: Number(port || 443) };
};
/** A managed Home uses nothing of the computer that it runs on, also for a host that was saved before. */
const notHere = new Proxy({} as BoxProvider, {
  get: (_, name) => (name === 'close' ? () => {} : () => Promise.reject(new BoxError('host_denied', 'Home runs in the cloud. Enter the SSH address of a computer on your network, such as ssh://user@192.168.1.5.'))),
});
/* The colon keeps this name out of {{secret:NAME}}, so no tool call of a Bot can ask for one. */
const tokenEntry = (host: string) => `box-host:${host}`;

async function realDriver({ platform, address, settings = {} }: BoxHost, token: ReadToken, home: string, network?: PrivateNetwork): Promise<VmDriver> {
  switch (platform) {
    case 'hv':
    case 'vb':
      return desktopVm({ platform, address, settings }, home, network?.sshConfig);
    case 'pve':
    case 'nas':
    case 'vs':
      return serverVm({ platform, address, settings }, await token(), network?.dial);
    default:
      throw new Error(`${address} is a Docker host, which makes no virtual machine`);
  }
}

/** The hosts that the user attached, and which Bot uses which computer on them. The token of a host is in the keychain only, and ssh keeps the keys. */
export class BoxHosts {
  readonly #options: Options;
  readonly #placement: PlacementFile;
  readonly #machines: MachineFile;
  readonly #tokens = new Map<string, string>();
  readonly #hostChanges = new Set<string>();
  readonly #boxChanges = new Map<Target, Change>();
  #attached: readonly Attached[];

  constructor(options: Options) {
    this.#options = options;
    this.#placement = new PlacementFile(options.home);
    this.#machines = new MachineFile(options.home);
    this.#attached = this.#read().map((host) => ({ host, provider: this.#connect(host) }));
  }

  get home(): string {
    return this.#options.home;
  }

  get network(): PrivateNetwork | undefined {
    return this.#options.network;
  }

  overview(): Promise<HostView[]> {
    return Promise.all(this.#attached.map(viewOf));
  }

  /** Tries the connection and saves nothing. Returns the fingerprint of a certificate that the user has to trust first, and then the token was not sent. */
  async check({ token, ...host }: NewHost): Promise<string | null> {
    this.#refuseTaken(host);
    const { network } = this.#options;
    if (network && !needsToken(host)) {
      const address = parseHostAddress(host.address);
      const fingerprint = address?.kind === 'ssh' ? await network.trust(address, host.settings?.certificate) : null;
      if (fingerprint !== null) return fingerprint;
    }
    if (needsToken(host) && host.settings?.certificate === undefined) {
      const certificate = await unknownCertificate(host.address, network?.dial);
      if (certificate !== null) return certificate;
      this.#refuseTaken(host);
    }
    const provider = this.#connect(host, this.#given(token));
    try {
      await provider.health();
      return null;
    } finally {
      provider.close();
    }
  }

  /** The same name and address again replaces the token, the certificate and the settings of that host. */
  async attach({ token, ...host }: NewHost): Promise<HostView> {
    if ((await this.check({ token, ...host })) !== null) throw new BoxError('host_denied', 'Compare the fingerprint of the certificate and trust it first.');
    this.#refuseTaken(host);
    if (token !== undefined && needsToken(host)) {
      this.#hostChanges.add(host.name);
      try {
        await this.#keychain((keychain) => keychain.set(tokenEntry(host.name), token));
        this.#tokens.set(host.name, token);
      } finally {
        this.#hostChanges.delete(host.name);
      }
    }
    const old = this.#attached.find((each) => each.host.name === host.name);
    old?.provider.close();
    const attached = { host, provider: this.#connect(host) };
    this.#save(old ? this.#attached.map((each) => (each === old ? attached : each)) : [...this.#attached, attached]);
    return viewOf(attached);
  }

  async detach(name: string): Promise<boolean> {
    this.#refuseChanging(name);
    const gone = this.#attached.find(({ host }) => host.name === name);
    if (!gone) return false;
    this.#refuseChanges(name);
    this.#refuseUsed((target) => target.host === name);
    if (this.#machines.on(name).length > 0) throw new BoxError('in_use', `Skydocked made virtual machines on ${name}. Delete its computers first, or they would keep running without you.`);
    this.#save(this.#attached.filter((each) => each !== gone));
    this.#placement.forget((target) => target.host === name);
    gone.provider.close();
    if (needsToken(gone.host)) {
      this.#tokens.delete(name);
      this.#hostChanges.add(name);
      try {
        await this.#keychain((keychain) => keychain.delete(tokenEntry(name)));
      } finally {
        this.#hostChanges.delete(name);
      }
    }
    return true;
  }

  provider(name: string): BoxProvider {
    const attached = this.#attached.find(({ host }) => host.name === name);
    if (!attached) throw new BoxError('missing', `there is no host named ${name}`);
    return attached.provider;
  }

  /** A Bot that is named here uses the computer from now on, and waits while it is set up. */
  async provision(host: string, { name, bot, isPrivate }: Provision): Promise<Box> {
    if (bot !== null) this.#refuseUnknown(bot);
    if (isPrivate && this.#placement.current.privateBoxes.some((each) => each.bot === bot)) throw new BoxError('exists', 'this Bot has a private computer already');
    const target = { host, box: name };
    const owner = isPrivate ? bot : null;
    return this.#reserve(target, { kind: 'create', owner }, () => this.provider(host).provision(name, owner ?? undefined, (instanceId) => {
      if (bot !== null) this.#placement.assign(bot, target, isPrivate, instanceId);
    }));
  }

  createBox(host: string, spec: BoxSpec): Promise<Box> {
    return this.#reserve({ host, box: spec.name }, { kind: 'create', owner: null }, () => this.provider(host).createBox(spec));
  }

  async #reserve<T>(target: Target, change: Change, work: () => Promise<T>): Promise<T> {
    const { host, box: name } = target;
    this.#refuseChanging(host);
    // Keep the name reserved from the first host check through the final placement write.
    for (const [pending, reserved] of this.#boxChanges) {
      if (isSameTarget(pending, target)) {
        if (change.kind === 'create' && reserved.kind === 'create') throw new BoxError('exists', `Skydocked is already setting up ${name} on ${host}.`);
        throw new BoxError('in_use', `Skydocked is changing ${name} on ${host}. Try again when it finishes.`);
      }
      if (change.kind === 'create' && reserved.kind === 'create' && change.owner !== null && change.owner === reserved.owner)
        throw new BoxError('exists', 'Skydocked is already setting up a private computer for this Bot.');
    }
    this.#boxChanges.set(target, change);
    try {
      return await work();
    } finally {
      this.#boxChanges.delete(target);
    }
  }

  destroy(target: Target, expectedInstanceId: string): Promise<void> {
    return this.#reserve(target, { kind: 'delete' }, () => this.#destroy(target, expectedInstanceId));
  }

  async #destroy(target: Target, expectedInstanceId: string): Promise<void> {
    await this.provider(target.host).destroyBox(target.box, (box) => {
      if (expectedInstanceId !== (box?.instanceId ?? this.#placement.on(target.host).get(target.box)?.missingId)) {
        throw new BoxError('in_use', `${target.box} changed since you selected it. Refresh the list and check the computer before deleting it.`);
      }
      if (box && !box.lost) this.#refuseUsed((used) => isSameTarget(used, target));
    });
    this.#placement.forget((used) => isSameTarget(used, target));
  }

  placement(): Placement {
    return this.#placement.current;
  }

  async #assignReviewed({ instanceId, ...target }: ReviewedTarget, save: (target: Target, box: Box) => void): Promise<void> {
    await this.#reserve(target, { kind: 'assign' }, async () => {
      const box = await this.provider(target.host).status(target.box);
      if (box.instanceId !== instanceId) throw new BoxError('in_use', `${target.box} changed since you selected it. Refresh the list and review the assignment again.`);
      save(target, box);
    });
  }

  async setDefault(reviewed: ReviewedTarget | null): Promise<void> {
    if (!reviewed) return this.#placement.setDefault(null);
    await this.#assignReviewed(reviewed, (target, box) => {
      if (box.privateBot !== undefined) throw new BoxError('host_denied', `${target.box} is private to one Bot, so it cannot be the default computer`);
      this.#placement.setDefault(target, box.instanceId);
    });
  }

  async assign(bot: string, reviewed: ReviewedTarget | null): Promise<void> {
    this.#refuseUnknown(bot);
    if (!reviewed) return this.#placement.assign(bot, null);
    await this.#assignReviewed(reviewed, (target, box) => {
      if (box.privateBot !== undefined && box.privateBot !== bot) throw new BoxError('host_denied', `${target.box} is private to another Bot`);
      this.#placement.assign(bot, target, false, box.instanceId);
    });
  }

  targetFor(bot: string): Target | null {
    return this.#placement.targetOf(bot);
  }

  runtime({ host, box }: Target, bot: string): Promise<BoxRuntime> {
    return this.provider(host).runtime(box, bot);
  }

  async screen(bot: string): Promise<BoxConnection> {
    const target = this.targetFor(bot);
    if (!target) throw new BoxError('missing', 'this Bot works on this computer, so it has no screen of its own');
    return this.provider(target.host).connectUrl(target.box, bot);
  }

  close(): void {
    for (const { provider } of this.#attached) provider.close();
  }

  #refuseChanging(name: string): void {
    if (this.#hostChanges.has(name)) throw new BoxError('in_use', 'Wait for the host credentials to finish saving.');
  }

  #refuseChanges(name: string): void {
    for (const target of this.#boxChanges.keys()) {
      if (target.host === name) throw new BoxError('in_use', `Skydocked is changing a computer on ${name}. Wait until it is done.`);
    }
  }

  #refuseTaken({ name, address, platform }: Omit<NewHost, 'token'>): void {
    this.#refuseChanging(name);
    const taken = this.#attached.find(({ host }) => host.name === name)?.host;
    if (!taken) return;
    if (!needsToken(taken) || taken.platform !== platform || taken.address !== address) throw new BoxError('exists', `there is already a host named ${name}`);
    this.#refuseChanges(name);
    if (this.#machines.on(name).some(({ step }) => step === 'creating' || step === 'installing')) throw new BoxError('in_use', `Skydocked is setting up a computer on ${name}. Wait until it is done.`);
  }

  #refuseUnknown(bot: string): void {
    if (!this.#options.hasBot(bot)) throw new BoxError('missing', 'there is no such Bot');
  }

  #refuseUsed(isIt: (target: Target) => boolean): void {
    const { defaultBox, assignments } = this.#placement.current;
    if (defaultBox && isIt(defaultBox)) throw new BoxError('in_use', `${defaultBox.box} is the default computer. Choose another default first.`);
    const used = assignments.find(({ bot, target }) => isIt(target) && this.#options.hasBot(bot));
    if (used) throw new BoxError('in_use', `a Bot uses ${used.target.box}. Move the Bot to another computer first.`);
  }

  async #keychain<Result>(use: (keychain: Keychain) => Promise<Result>): Promise<Result> {
    try {
      return await use(await this.#options.openKeychain());
    } catch (error) {
      throw new BoxError('host_denied', `cannot use the keychain: ${errorMessage(error)}`);
    }
  }

  #given(token: string | undefined): ReadToken {
    return () => {
      if (!token) throw new BoxError('host_denied', 'this platform needs an API token or a password');
      this.#options.secrets.hide({ BOX_HOST_TOKEN: token });
      return Promise.resolve(token);
    };
  }

  #saved(host: BoxHost): ReadToken {
    return async () => {
      const token = this.#tokens.get(host.name) ?? (await this.#keychain((keychain) => keychain.get(tokenEntry(host.name))));
      if (!token) throw new BoxError('host_denied', `the token of ${host.name} is not in the keychain. Remove the host and add it again.`);
      this.#options.secrets.hide({ BOX_HOST_TOKEN: token });
      this.#tokens.set(host.name, token);
      return token;
    };
  }

  #connect(host: BoxHost, token = this.#saved(host)): BoxProvider {
    const { home, source, driverOf = realDriver, network } = this.#options;
    const { name, address, platform = 'docker' } = host;
    if (network && !needsToken(host) && parseHostAddress(address)?.kind !== 'ssh') return notHere;
    const placements = () => this.#placement.on(name);
    if (platform !== 'docker') {
      let made: Promise<VmDriver> | undefined;
      const driver = () => {
        made ??= driverOf(host, token, home, network).catch((error: unknown) => {
          made = undefined;
          throw error;
        });
        return made;
      };
      return new VmHostProvider({ host: name, platform, home, machines: this.#machines, placements, repository: source.repository, driver, ...(network && { network: { network, of: needsToken(host) ? serverAt(address) : undefined } }) });
    }
    const parsed = parseHostAddress(address);
    if (!parsed) throw new Error(`${address} is not the address of a Docker host`);
    return new DockerHostProvider(new DockerHost(parsed, home, network ? ['ssh', '-F', network.sshConfig] : ['ssh']), source, placements);
  }

  get #path(): string {
    return join(this.#options.home, 'box-hosts.json');
  }

  #read(): BoxHost[] {
    if (!existsSync(this.#path)) return [];
    try {
      return HostsFile.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).hosts;
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again: ${errorMessage(error)}`);
    }
  }

  #save(next: readonly Attached[]): void {
    writePrivateJson(this.#path, { hosts: next.map(({ host }) => host) });
    this.#attached = next;
  }
}

async function viewOf({ host, provider }: Attached): Promise<HostView> {
  try {
    const [health, boxes] = await Promise.all([provider.health(), provider.listBoxes()]);
    return { ...host, status: { state: 'ready', ...health }, boxes };
  } catch (error) {
    if (!(error instanceof BoxError)) throw error;
    return { ...host, status: { state: 'error', kind: error.kind, message: error.message }, boxes: [] };
  }
}
