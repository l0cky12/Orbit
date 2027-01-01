import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { errorMessage } from '../logger.js';
import { DockerHost, messageOf, type EngineAnswer } from './docker-host.js';
import { withMissingBoxes } from './placement.js';
import type { BoxProvider } from './provider.js';
import { SECCOMP_PROFILE } from './seccomp.js';
import { desktopLink } from './ticket.js';
import { Tunnel } from './tunnel.js';
import { BoxError, type Box, type BoxConnection, type BoxRuntime, type BoxSpec, type BoxState, type HostHealth } from './types.js';

export const IMAGE = 'orbit-box:debian13';
const NETWORK = 'orbit-boxes';
const ALLOW_EACH_OTHER = 'com.docker.network.bridge.enable_icc';
const FIRST_PORT = 7720;
const LAST_PORT = 7819;
const STOP_GRACE_S = 10;
const CHANGE_WITHIN_MS = 45_000;
const IMAGE_WITHIN_MS = 45 * 60_000;
const GIB = 1024 ** 3;

/** `scripts/proxmox-box-host.sh` sets this label on the Docker daemon to the Tailscale address of the host. */
const PUBLISH_LABEL = /^orbit\.publish=(100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})$/;

const Info = z.object({ ServerVersion: z.string(), Labels: z.array(z.string()).nullish() });
const Row = z.object({
  Id: z.string(), State: z.string(), Status: z.string(),
  Labels: z.object({ 'orbit.box': z.string(), 'orbit.port': z.coerce.number().int().min(FIRST_PORT).max(LAST_PORT), 'orbit.owner': z.string().min(1).optional(), 'skydocked.setup': z.string().optional() }),
  Mounts: z.array(z.object({ Type: z.string(), Name: z.string().optional() })).nullish(),
});
type Row = z.infer<typeof Row>;
const Created = z.object({ Id: z.string() });
const Details = z.object({
  Config: z.object({ Env: z.array(z.string()) }),
  HostConfig: z.object({ PortBindings: z.record(z.string(), z.array(z.object({ HostIp: z.string() }))) }),
});
const ProbeDetails = z.object({ HostConfig: z.object({ MaskedPaths: z.array(z.string()).nullish() }) });
const Volumes = z.object({ Volumes: z.array(z.object({ Name: z.string() })).nullish() });
const Network = z.object({ Driver: z.string(), Options: z.record(z.string(), z.string()).nullish() });

function engineFailed(answer: EngineAnswer) {
  const message = messageOf(answer);
  if (message.includes('bridge-nf-call-iptables') || message.includes('DOCKER_IGNORE_BR_NETFILTER_ERROR')) {
    return new BoxError('engine_failed', 'Docker cannot isolate computers on this host. Ask the Docker host administrator to enable bridge filtering (br_netfilter), then try again.');
  }
  return new BoxError('engine_failed', `Docker refused: ${message}`);
}
function parsed<T>(schema: z.ZodType<T>, { body }: EngineAnswer): T {
  const answer = schema.safeParse(body);
  if (!answer.success) throw new BoxError('engine_failed', `Docker gave an answer that Skydocked cannot read: ${z.prettifyError(answer.error)}`);
  return answer.data;
}
const ownerConflict = 'The Docker owner label differs from the private reservation. Ask the host administrator to restore the original computer or back up and remove the replacement before clearing the assignment.';
const replaced = 'The assigned computer was replaced. Move the Bots and clear the default before assigning the replacement. For a private computer, ask the host administrator to restore the original.';
const changed = (name: string) => new BoxError('in_use', `${name} changed on the Docker host. Refresh the list and check the computer before trying again.`);
const missing = (name: string) => new BoxError('missing', `there is no box named ${name}`);
const imageMissing = () => new BoxError('image_missing', `the host has no ${IMAGE} image. Run scripts/proxmox-box-host.sh there, or build the image.`);
const ImageDetails = z.object({ Config: z.object({ Labels: z.record(z.string(), z.string()).nullish() }) });
const canServeBots = (answer: EngineAnswer) => ImageDetails.safeParse(answer.body).data?.Config.Labels?.['orbit.tools'] === '1';
const isPortTaken = (answer: EngineAnswer) => /port is already allocated|address already in use/i.test(messageOf(answer));

/* The engine reports the health of a container in a list only inside this text, for example "Up 2 minutes (healthy)". */
function stateOf({ State, Status }: Row): BoxState {
  if (State === 'exited' || State === 'created') return 'stopped';
  if (State !== 'running' || Status.includes('(unhealthy)')) return 'unhealthy';
  return Status.includes('(health: starting)') ? 'starting' : 'running';
}

const boxOf = (row: Row): Box => ({ name: row.Labels['orbit.box'], instanceId: row.Id, state: stateOf(row), ...(row.Labels['orbit.owner'] && { privateBot: row.Labels['orbit.owner'] }) });
const ownedBy = (name?: string) => encodeURIComponent(JSON.stringify({ label: [name === undefined ? 'orbit.box' : `orbit.box=${name}`] }));
/* The labels keep the old prefix: every computer that uses the host finds its boxes and the free ports by them, whatever its version. */
const containerName = (name: string) => `skydocked-box-${name}`;
/* A volume that has the name already is mounted as it is, so the name is new each time and only the label says whose it is. */
const newVolume = (name: string, target: string) => ({ Type: 'volume', Source: `${containerName(name)}-${randomBytes(6).toString('hex')}`, Target: target, VolumeOptions: { Labels: { 'orbit.box': name } } });

function containerFor(name: string, port: number, token: string, publishOn: string[], defaultMasks: string[], privateBot?: string, setupId?: string) {
  return {
    Image: IMAGE,
    Hostname: name,
    Env: [`ORBIT_BOX_TOKEN=${token}`, `ORBIT_BOX_PORT=${port}`],
    Labels: { 'orbit.box': name, 'orbit.port': String(port), ...(privateBot && { 'orbit.owner': privateBot }), ...(setupId && { 'skydocked.setup': setupId }) },
    ExposedPorts: { [`${port}/tcp`]: {} },
    HostConfig: {
      NetworkMode: NETWORK,
      /* A client proves the address it reached with this port, so the box must listen on the port that the host publishes. */
      PortBindings: { [`${port}/tcp`]: publishOn.map((HostIp) => ({ HostIp, HostPort: String(port) })) },
      RestartPolicy: { Name: 'unless-stopped' },
      Mounts: [newVolume(name, '/workspace'), newVolume(name, '/home/orbit')],
      CapDrop: ['ALL'],
      /* AppArmor's profile for containers denies every mount, and bubblewrap inside the box needs mounts in its own namespace. */
      SecurityOpt: ['no-new-privileges', 'apparmor=unconfined', `seccomp=${SECCOMP_PROFILE}`],
      /* Docker covers parts of /proc, and while one cover is left the kernel refuses bubblewrap a /proc of its own. All the paths that Docker makes read-only are in /proc. */
      MaskedPaths: defaultMasks.filter((path) => !path.startsWith('/proc/')),
      ReadonlyPaths: [],
      Memory: 4 * GIB,
      PidsLimit: 2_048,
      ShmSize: GIB / 2,
    },
  };
}

/** Where the image of a box comes from when the host does not have it. */
export type ImageSource = { image: string; repository: string };

/** Setup progress lives only as long as agentd. Assignments survive a restart. */
type Setup = { box: Box; isCancelled: boolean };
type ImageWork = { detail: string; listeners: Set<(detail: string) => void>; done: Promise<void> };

/** Docker holds the whole state of the boxes that are set up, so two computers can use one host and Skydocked has nothing to keep in step. */
export class DockerHostProvider implements BoxProvider {
  readonly #host: DockerHost;
  readonly #tunnels = new Map<number, Tunnel>();
  readonly #source: ImageSource | undefined;
  readonly #placements: () => ReadonlyMap<string, string | undefined>;
  readonly #assignedInstance: (name: string) => string | undefined;
  readonly #setups = new Map<string, Setup>();
  readonly #creating = new Set<string>();
  #imageWork: ImageWork | null = null;
  #isClosed = false;

  constructor(host: DockerHost, source?: ImageSource, placements: () => ReadonlyMap<string, string | undefined> = () => new Map(), assignedInstance: (name: string) => string | undefined = () => undefined) {
    this.#host = host;
    this.#source = source;
    this.#placements = placements;
    this.#assignedInstance = assignedInstance;
  }

  async health(): Promise<HostHealth> {
    const { version, hasImage, publishAddress } = await this.#inspectHost();
    return { engine: version, hasImage, phoneReady: publishAddress !== null };
  }

  async listBoxes(): Promise<Box[]> {
    const rows = await this.#rows();
    const placements = this.#placements();
    const made = rows.map((row): Box => {
      const name = row.Labels['orbit.box'];
      const privateBot = placements.get(name);
      if (privateBot && privateBot !== row.Labels['orbit.owner']) return { name, instanceId: row.Id, state: 'unhealthy', privateBot, conflict: true, detail: ownerConflict };
      if (this.#replaced(row)) return { ...boxOf(row), state: 'unhealthy', conflict: true, detail: replaced };
      return this.#view(row);
    });
    const pending = [...this.#setups.values()].map(({ box }) => box).filter(({ name }) => made.every((box) => box.name !== name));
    return withMissingBoxes([...made, ...pending], placements,
      'Docker cannot find this computer. Check the host, then choose Delete to clear its assignments before creating it again.');
  }

  /** A container that was only just made is not a box that the user stopped. */
  #view(row: Row): Box {
    const box = boxOf(row);
    const setup = this.#setups.get(box.name)?.box;
    return setup?.state === 'starting' && box.state === 'stopped' ? { ...setup, instanceId: row.Id } : box;
  }

  /** Both create routes must claim the name before their first request to Docker. */
  #claim(name: string): void {
    if (this.#creating.has(name) || this.#placements().has(name)) throw new BoxError('exists', `there is already a box named ${name}`);
    this.#creating.add(name);
  }

  async provision(name: string, privateBot?: string, commitPlacement?: (instanceId: string) => void): Promise<Box> {
    this.#claim(name);
    // Placement must be durable before creation. Docker labels are immutable for the life of the container.
    const instanceId = `setup-${randomBytes(16).toString('hex')}`;
    try {
      if ((await this.#rows(name)).length > 0) throw new BoxError('exists', `there is already a box named ${name}`);
      if (this.#isClosed) throw new BoxError('missing', 'this host is not attached any more');
      commitPlacement?.(instanceId);
    } catch (error) {
      this.#creating.delete(name);
      throw error;
    }
    const setup: Setup = { box: { name, instanceId, state: 'starting', ...(privateBot !== undefined && { privateBot }), detail: 'Looking for the Skydocked image' }, isCancelled: false };
    this.#setups.set(name, setup);
    this.#setUp(name, setup, privateBot).catch((error: unknown) => {
      setup.box = { ...setup.box, state: 'unhealthy', lost: true, detail: `Setup failed: ${errorMessage(error)}` };
    }).finally(() => this.#creating.delete(name));
    return setup.box;
  }

  async #setUp(name: string, setup: Setup, privateBot: string | undefined): Promise<void> {
    const tell = (detail: string) => void (setup.box = { ...setup.box, detail });
    await this.#ensureImage(tell);
    if (setup.isCancelled || this.#isClosed) return;
    tell('Starting the computer');
    await this.#create(name, privateBot, setup);
    this.#setups.delete(name);
  }

  /** Computers that are made at the same time wait for one image, because the second of two builds fails. */
  async #ensureImage(tell: (detail: string) => void): Promise<void> {
    if ((await this.#inspectHost()).canServeBots) return;
    if (!this.#imageWork) {
      const work: ImageWork = { detail: '', listeners: new Set(), done: Promise.resolve() };
      work.done = this.#getImage((detail) => {
        work.detail = detail;
        for (const listener of work.listeners) listener(detail);
      }).finally(() => (this.#imageWork = null));
      this.#imageWork = work;
    }
    const { detail, listeners, done } = this.#imageWork;
    listeners.add(tell);
    tell(detail);
    await done;
  }

  /** A published image takes seconds. Without one, the host builds the same image from the source of Skydocked. */
  async #getImage(tell: (detail: string) => void): Promise<void> {
    if (!this.#source) throw imageMissing();
    const { image, repository } = this.#source;
    tell('Downloading the Skydocked image');
    const at = image.lastIndexOf(':');
    const query = `fromImage=${encodeURIComponent(image.slice(0, at))}&tag=${encodeURIComponent(image.slice(at + 1))}`;
    const pulled = await this.#host.request('POST', `/images/create?${query}`, undefined, IMAGE_WITHIN_MS).catch(() => null);
    // A pull can fail after the engine answered 200, so only the image itself shows that it worked.
    const found = pulled && pulled.status < 400 ? await this.#call('GET', `/images/${image}/json`, undefined, [404]) : null;
    if (found?.status === 200 && canServeBots(found)) {
      const [repo, tag] = IMAGE.split(':');
      await this.#call('POST', `/images/${image}/tag?repo=${repo}&tag=${tag}`);
      return;
    }
    tell('Building the Skydocked image. The first computer on a host takes several minutes.');
    const failure = await this.#host.docker(['buildx', 'build', '--load', '--quiet', '--tag', IMAGE, '--file', 'docker/orbit-box-debian13/Dockerfile', repository], IMAGE_WITHIN_MS).then(() => null, (error: unknown) => error);
    // Another computer can have built the image on this host in the meantime.
    if ((await this.#inspectHost()).canServeBots) return;
    throw failure ?? new BoxError('image_missing', 'the image that the host built is too old for this version of Skydocked');
  }

  async createBox({ name }: BoxSpec, privateBot?: string): Promise<Box> {
    this.#claim(name);
    try {
      return await this.#create(name, privateBot);
    } finally {
      this.#creating.delete(name);
    }
  }

  async #create(name: string, privateBot?: string, setup?: Setup): Promise<Box> {
    const [rows, { hasImage, publishAddress }] = await Promise.all([this.#rows(), this.#inspectHost(), this.#ensureNetwork()]);
    if (rows.some((row) => row.Labels['orbit.box'] === name)) throw new BoxError('exists', `there is already a box named ${name}`);
    if (!hasImage) throw imageMissing();
    const orphans = await this.#volumes(name);
    if (orphans.length > 0) {
      if ((await this.#rows(name)).length > 0) throw changed(name);
      await this.#deleteVolumes(orphans);
    }
    const publishOn = ['127.0.0.1', ...(publishAddress === null ? [] : [publishAddress])];
    const defaultMasks = await this.#defaultMasks(name);
    const token = randomBytes(32).toString('hex');
    const used = new Set(rows.map((row) => row.Labels['orbit.port']));
    for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
      if (used.has(port)) continue;
      const spec = containerFor(name, port, token, publishOn, defaultMasks, privateBot, setup?.box.instanceId);
      const result = await this.#run(name, spec);
      if (typeof result === 'string') {
        const row = await this.#row(name);
        if (row.Id !== result) throw changed(name);
        if (setup?.isCancelled) {
          await this.#takeBack([`/containers/${result}?force=true`, ...spec.HostConfig.Mounts.map(({ Source }) => `/volumes/${Source}`)]);
        }
        return this.#view(row);
      }
      if (!isPortTaken(result)) throw engineFailed(result);
    }
    throw new BoxError('no_free_port', `the host has no free port from ${FIRST_PORT} to ${LAST_PORT}`);
  }

  async startBox(name: string): Promise<Box> {
    const { Id } = await this.#row(name);
    await this.#call('POST', `/containers/${Id}/start`);
    return this.status(name);
  }

  async stopBox(name: string): Promise<Box> {
    const { Id, Labels } = await this.#row(name);
    this.#closeTunnel(Labels['orbit.port']);
    await this.#call('POST', `/containers/${Id}/stop?t=${STOP_GRACE_S}`);
    return this.status(name);
  }

  async destroyBox(name: string, check?: (box: Box | undefined) => void): Promise<void> {
    const observed = await this.#rows(name);
    const [row] = observed;
    if (observed.length > 1) throw changed(name);
    const setup = this.#setups.get(name);
    const box = row ? this.#view(row) : setup?.box;
    check?.(box);

    // Docker names can be reused by another device. Only delete volumes both labelled
    // for this computer and mounted by the exact container we checked.
    const mounted = new Set(row?.Mounts?.filter(({ Type }) => Type === 'volume').map(({ Name }) => Name));
    const volumes = row ? (await this.#volumes(name)).filter((volume) => mounted.has(volume)) : [];
    const current = await this.#rows(name);
    if (current.length !== observed.length || current[0]?.Id !== row?.Id) throw changed(name);
    if (setup) setup.isCancelled = true;
    this.#setups.delete(name);
    if (!row) return;
    this.#closeTunnel(row.Labels['orbit.port']);
    const removed = await this.#call('DELETE', `/containers/${row.Id}?force=true`, undefined, [404]);
    if (removed.status === 404) throw changed(name);
    await this.#deleteVolumes(volumes);
  }

  async status(name: string): Promise<Box> {
    const [row] = await this.#rows(name);
    if (row) return this.#view(row);
    const pending = this.#setups.get(name);
    if (!pending) throw missing(name);
    return pending.box;
  }

  async runtime(name: string, bot: string): Promise<BoxRuntime> {
    const { url, port, token } = await this.#access(name, bot);
    return { url, port, token };
  }

  async connectUrl(name: string, bot?: string): Promise<BoxConnection> {
    const { url, port, token, publishAddress } = await this.#access(name, bot);
    return {
      desktopUrl: desktopLink(url, token, bot),
      phone: bot !== undefined || publishAddress === undefined ? null : { address: `http://${publishAddress}:${port}`, token },
    };
  }

  async #access(name: string, bot?: string) {
    const row = await this.#row(name);
    const state = stateOf(row);
    if (bot !== undefined && row.Labels['orbit.owner'] !== undefined && row.Labels['orbit.owner'] !== bot) throw new BoxError('host_denied', 'This computer belongs to another Bot.');
    if (state === 'stopped' || state === 'starting' || (bot !== undefined && state !== 'running')) throw new BoxError('not_running', `${name} is ${state}. Wait until it is running, then connect.`);
    const port = row.Labels['orbit.port'];
    const { Config, HostConfig } = parsed(Details, await this.#call('GET', `/containers/${row.Id}/json`));
    const token = Config.Env.find((entry) => entry.startsWith('ORBIT_BOX_TOKEN='))?.slice('ORBIT_BOX_TOKEN='.length);
    if (!token) throw new BoxError('engine_failed', `the container of ${name} has no token. Delete the box and create it again.`);
    const publishAddress = Object.values(HostConfig.PortBindings).flat().find(({ HostIp }) => HostIp !== '127.0.0.1')?.HostIp;
    const localPort = this.#host.isRemote ? await this.#tunnelTo(port) : port;
    return { url: `http://127.0.0.1:${localPort}`, token, port, publishAddress };
  }

  close(): void {
    this.#isClosed = true;
    for (const port of [...this.#tunnels.keys()]) this.#closeTunnel(port);
  }

  /** Newer engines cover more, and some covers depend on the processor of the host. Only a container shows the list, so this makes one that never starts.
   * If its delete fails, it stays: nothing shows that an old one is Skydocked's and that no other computer reads it, and it holds no files. */
  async #defaultMasks(name: string): Promise<string[]> {
    /* Without the tmpfs mounts, the engine makes a volume for each volume path of the image. */
    const container = { Image: IMAGE, Labels: { 'orbit.probe': name }, HostConfig: { Tmpfs: { '/workspace': '', '/home/orbit': '' } } };
    const created = await this.#call('POST', '/containers/create', container, [404]);
    if (created.status === 404) throw imageMissing();
    const { Id } = parsed(Created, created);
    try {
      const { HostConfig } = parsed(ProbeDetails, await this.#call('GET', `/containers/${Id}/json`));
      return HostConfig.MaskedPaths ?? ['/sys/firmware', '/sys/devices/virtual/powercap'];
    } finally {
      await this.#takeBack([`/containers/${Id}`]);
    }
  }

  /** Returns the new container ID or the refusal of the engine. It takes back only what it made, because another computer can have made this box again by then. */
  async #run(name: string, container: ReturnType<typeof containerFor>): Promise<EngineAnswer | string> {
    const made = container.HostConfig.Mounts.map(({ Source }) => `/volumes/${Source}`);
    const created = await this.#host.request('POST', `/containers/create?name=${containerName(name)}`, container, CHANGE_WITHIN_MS);
    if (created.status === 409) throw new BoxError('exists', `there is already a container named ${containerName(name)}`);
    if (created.status >= 400) {
      await this.#takeBack(made);
      if (created.status === 404) throw imageMissing();
      return created;
    }
    const { Id } = parsed(Created, created);
    const started = await this.#host.request('POST', `/containers/${Id}/start`, undefined, CHANGE_WITHIN_MS);
    if (started.status < 400) return Id;
    await this.#takeBack([`/containers/${Id}?force=true`, ...made]);
    return started;
  }

  /** The reason that the box did not start matters more than a failure here. A box or a volume that stays has the label of its box, so a later delete removes it. */
  async #takeBack(paths: string[]): Promise<void> {
    for (const path of paths) await this.#host.request('DELETE', path, undefined, CHANGE_WITHIN_MS).catch(() => {});
  }

  /** A create or a delete that lost its connection halfway leaves these behind. */
  async #volumes(name: string): Promise<string[]> {
    const { Volumes: volumes } = parsed(Volumes, await this.#call('GET', `/volumes?filters=${ownedBy(name)}`));
    return (volumes ?? []).map(({ Name }) => Name);
  }

  async #deleteVolumes(volumes: string[]): Promise<void> {
    for (const volume of volumes) await this.#call('DELETE', `/volumes/${volume}`, undefined, [404]);
  }

  async #tunnelTo(port: number): Promise<number> {
    if (this.#isClosed) throw new BoxError('missing', 'this host is not attached any more');
    let tunnel = this.#tunnels.get(port);
    if (!tunnel) {
      tunnel = new Tunnel(() => this.#host.dialLoopback(port));
      this.#tunnels.set(port, tunnel);
    }
    return tunnel.open();
  }

  #closeTunnel(port: number): void {
    this.#tunnels.get(port)?.close();
    this.#tunnels.delete(port);
  }

  async #inspectHost(): Promise<{ version: string; hasImage: boolean; canServeBots: boolean; publishAddress: string | null }> {
    const [info, image] = await Promise.all([this.#call('GET', '/info'), this.#call('GET', `/images/${IMAGE}/json`, undefined, [404])]);
    const { ServerVersion, Labels } = parsed(Info, info);
    const publishAddress = (Labels ?? []).map((label) => PUBLISH_LABEL.exec(label)?.[1]).find((address) => address !== undefined) ?? null;
    return { version: ServerVersion, hasImage: image.status === 200, canServeBots: canServeBots(image), publishAddress };
  }

  /** Boxes on this network reach the internet, but not each other. */
  async #ensureNetwork(): Promise<void> {
    const inspect = () => this.#call('GET', `/networks/${NETWORK}`, undefined, [404]);
    let found = await inspect();
    if (found.status === 404) {
      await this.#call('POST', '/networks/create', { Name: NETWORK, Driver: 'bridge', Options: { [ALLOW_EACH_OTHER]: 'false' } }, [409]);
      found = await inspect();
    }
    const { Driver, Options } = parsed(Network, found);
    if (Driver !== 'bridge' || Options?.[ALLOW_EACH_OTHER] !== 'false')
      throw new BoxError('engine_failed', `boxes could reach each other on the Docker network ${NETWORK}. Remove it with "docker network rm ${NETWORK}", then try again.`);
  }

  #replaced(row: Row): boolean {
    const assigned = this.#assignedInstance(row.Labels['orbit.box']);
    if (!assigned) return false;
    return assigned.startsWith('setup-') ? assigned !== row.Labels['skydocked.setup'] : assigned !== row.Id;
  }

  /** The label keeps every action away from containers that Skydocked did not create. */
  async #rows(name?: string): Promise<Row[]> {
    const rows = parsed(z.array(Row), await this.#call('GET', `/containers/json?all=true&filters=${ownedBy(name)}`));
    // Check the whole response before a targeted action can inspect, change or delete any container.
    const owner = name === undefined ? undefined : this.#placements().get(name);
    if (owner && rows.some((row) => row.Labels['orbit.owner'] !== owner)) throw new BoxError('host_denied', ownerConflict);
    if (name !== undefined && rows.some((row) => this.#replaced(row))) throw new BoxError('in_use', replaced);
    return rows;
  }

  async #row(name: string): Promise<Row> {
    const [row] = await this.#rows(name);
    const setup = this.#setups.get(name)?.box;
    if (!row && setup) throw new BoxError('not_running', `${name} is not ready. ${setup.detail}`);
    if (!row) throw missing(name);
    return row;
  }

  async #call(method: string, path: string, body?: unknown, expected: number[] = []): Promise<EngineAnswer> {
    const answer = await this.#host.request(method, path, body, method === 'GET' ? undefined : CHANGE_WITHIN_MS);
    if (answer.status >= 400 && !expected.includes(answer.status)) throw engineFailed(answer);
    return answer;
  }
}
