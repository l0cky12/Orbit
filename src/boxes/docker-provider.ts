import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { DockerHost, messageOf, type EngineAnswer } from './docker-host.js';
import type { BoxProvider } from './provider.js';
import { SECCOMP_PROFILE } from './seccomp.js';
import { desktopLink } from './ticket.js';
import { Tunnel } from './tunnel.js';
import { BoxError, type Box, type BoxConnection, type BoxSpec, type BoxState, type HostHealth } from './types.js';

export const IMAGE = 'orbit-box:debian13';
const NETWORK = 'orbit-boxes';
const ALLOW_EACH_OTHER = 'com.docker.network.bridge.enable_icc';
const FIRST_PORT = 7720;
const LAST_PORT = 7819;
const STOP_GRACE_S = 10;
const CHANGE_WITHIN_MS = 45_000;
const GIB = 1024 ** 3;
/* Far longer than a create can take, so no computer still reads a probe this old. */
const PROBE_IS_OLD_S = 3_600;

/** `scripts/proxmox-box-host.sh` sets this label on the Docker daemon to the Tailscale address of the host. */
const PUBLISH_LABEL = /^orbit\.publish=(100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})$/;

const Info = z.object({ ServerVersion: z.string(), Labels: z.array(z.string()).nullish() });
const Row = z.object({ Id: z.string(), State: z.string(), Status: z.string(), Labels: z.object({ 'orbit.box': z.string(), 'orbit.port': z.coerce.number().int() }) });
type Row = z.infer<typeof Row>;
const Created = z.object({ Id: z.string() });
const Probe = z.object({ Id: z.string(), Created: z.number(), Names: z.array(z.string()), State: z.string() });
const Details = z.object({
  Config: z.object({ Env: z.array(z.string()) }),
  HostConfig: z.object({ PortBindings: z.record(z.string(), z.array(z.object({ HostIp: z.string() }))) }),
});
const ProbeDetails = z.object({ Created: z.string(), HostConfig: z.object({ MaskedPaths: z.array(z.string()).nullish() }) });
const Volumes = z.object({ Volumes: z.array(z.object({ Name: z.string() })).nullish() });
const Network = z.object({ Driver: z.string(), Options: z.record(z.string(), z.string()).nullish() });

const engineFailed = (answer: EngineAnswer) => new BoxError('engine_failed', `Docker refused: ${messageOf(answer)}`);
function parsed<T>(schema: z.ZodType<T>, { body }: EngineAnswer): T {
  const answer = schema.safeParse(body);
  if (!answer.success) throw new BoxError('engine_failed', `Docker gave an answer that Orbit cannot read: ${z.prettifyError(answer.error)}`);
  return answer.data;
}
const missing = (name: string) => new BoxError('missing', `there is no box named ${name}`);
const imageMissing = () => new BoxError('image_missing', `the host has no ${IMAGE} image. Run scripts/proxmox-box-host.sh there, or build the image.`);
const isPortTaken = (answer: EngineAnswer) => /port is already allocated|address already in use/i.test(messageOf(answer));

/* The engine reports the health of a container in a list only inside this text, for example "Up 2 minutes (healthy)". */
function stateOf({ State, Status }: Row): BoxState {
  if (State === 'exited' || State === 'created') return 'stopped';
  if (State !== 'running' || Status.includes('(unhealthy)')) return 'unhealthy';
  return Status.includes('(health: starting)') ? 'starting' : 'running';
}

const boxOf = (row: Row): Box => ({ name: row.Labels['orbit.box'], state: stateOf(row) });
const labelled = (label: string) => encodeURIComponent(JSON.stringify({ label: [label] }));
const ownedBy = (name?: string) => labelled(name === undefined ? 'orbit.box' : `orbit.box=${name}`);
const containerName = (name: string) => `orbit-box-${name}`;
const newProbeName = () => `orbit-probe-${randomBytes(6).toString('hex')}`;
/* Someone can copy a probe, label and all, so the label alone does not make a container one of Orbit's. A probe is dead when the engine began to delete it and failed. */
const isOwnProbe = ({ Names, State }: z.infer<typeof Probe>) => ['created', 'dead'].includes(State) && Names.some((name) => /^\/orbit-probe-[0-9a-f]{12}$/.test(name));
/* A volume that has the name already is mounted as it is, so the name is new each time and only the label says whose it is. */
const newVolume = (name: string, target: string) => ({ Type: 'volume', Source: `${containerName(name)}-${randomBytes(6).toString('hex')}`, Target: target, VolumeOptions: { Labels: { 'orbit.box': name } } });

function containerFor(name: string, port: number, token: string, publishOn: string[], defaultMasks: string[]) {
  return {
    Image: IMAGE,
    Hostname: name,
    Env: [`ORBIT_BOX_TOKEN=${token}`, `ORBIT_BOX_PORT=${port}`],
    Labels: { 'orbit.box': name, 'orbit.port': String(port) },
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

/** Docker holds the whole state of the boxes, so two computers can use one host and Orbit has nothing to keep in step. */
export class DockerHostProvider implements BoxProvider {
  readonly #host: DockerHost;
  readonly #tunnels = new Map<number, Tunnel>();
  #isClosed = false;

  constructor(host: DockerHost) {
    this.#host = host;
  }

  async health(): Promise<HostHealth> {
    const { version, hasImage, publishAddress } = await this.#inspectHost();
    return { engine: version, hasImage, phoneReady: publishAddress !== null };
  }

  async listBoxes(): Promise<Box[]> {
    return (await this.#rows()).map(boxOf).sort((a, b) => a.name.localeCompare(b.name));
  }

  async createBox({ name }: BoxSpec): Promise<Box> {
    const [rows, { hasImage, publishAddress }] = await Promise.all([this.#rows(), this.#inspectHost(), this.#ensureNetwork()]);
    if (rows.some((row) => row.Labels['orbit.box'] === name)) throw new BoxError('exists', `there is already a box named ${name}`);
    if (!hasImage) throw imageMissing();
    await this.#deleteVolumes(name);
    const publishOn = ['127.0.0.1', ...(publishAddress === null ? [] : [publishAddress])];
    const defaultMasks = await this.#defaultMasks(name);
    const token = randomBytes(32).toString('hex');
    const used = new Set(rows.map((row) => row.Labels['orbit.port']));
    for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
      if (used.has(port)) continue;
      const refusal = await this.#run(name, containerFor(name, port, token, publishOn, defaultMasks));
      if (refusal === null) return this.status(name);
      if (!isPortTaken(refusal)) throw engineFailed(refusal);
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

  async destroyBox(name: string): Promise<void> {
    for (const { Id, Labels } of await this.#rows(name)) {
      this.#closeTunnel(Labels['orbit.port']);
      await this.#call('DELETE', `/containers/${Id}?force=true`, undefined, [404]);
    }
    await this.#deleteVolumes(name);
  }

  async status(name: string): Promise<Box> {
    return boxOf(await this.#row(name));
  }

  async connectUrl(name: string): Promise<BoxConnection> {
    const row = await this.#row(name);
    const state = stateOf(row);
    if (state === 'stopped' || state === 'starting') throw new BoxError('not_running', `${name} is ${state}. Wait until it is running, then connect.`);
    const port = row.Labels['orbit.port'];
    const { Config, HostConfig } = parsed(Details, await this.#call('GET', `/containers/${row.Id}/json`));
    const token = Config.Env.find((entry) => entry.startsWith('ORBIT_BOX_TOKEN='))?.slice('ORBIT_BOX_TOKEN='.length);
    if (!token) throw new BoxError('engine_failed', `the container of ${name} has no token. Delete the box and create it again.`);
    const publishAddress = Object.values(HostConfig.PortBindings).flat().find(({ HostIp }) => HostIp !== '127.0.0.1')?.HostIp;
    const localPort = this.#host.isRemote ? await this.#tunnelTo(port) : port;
    return {
      desktopUrl: desktopLink(`http://127.0.0.1:${localPort}`, token),
      phone: publishAddress === undefined ? null : { address: `http://${publishAddress}:${port}`, token },
    };
  }

  close(): void {
    this.#isClosed = true;
    for (const port of [...this.#tunnels.keys()]) this.#closeTunnel(port);
  }

  /** Newer engines cover more, and some covers depend on the processor of the host. Only a container shows the list, so this makes one that never starts. */
  async #defaultMasks(name: string): Promise<string[]> {
    /* Without the tmpfs mounts, the engine makes a volume for each volume path of the image. */
    const container = { Image: IMAGE, Labels: { 'orbit.probe': name }, HostConfig: { Tmpfs: { '/workspace': '', '/home/orbit': '' } } };
    const created = await this.#call('POST', `/containers/create?name=${newProbeName()}`, container, [404]);
    if (created.status === 404) throw imageMissing();
    const { Id } = parsed(Created, created);
    try {
      const { Created: now, HostConfig } = parsed(ProbeDetails, await this.#call('GET', `/containers/${Id}/json`));
      await this.#deleteOldProbes(Date.parse(now) / 1_000 - PROBE_IS_OLD_S);
      return HostConfig.MaskedPaths ?? ['/sys/firmware', '/sys/devices/virtual/powercap'];
    } finally {
      await this.#takeBack([`/containers/${Id}`]);
    }
  }

  /** Returns the refusal of the engine, or null. It takes back only what it made, because another computer can have made this box again by then. */
  async #run(name: string, container: ReturnType<typeof containerFor>): Promise<EngineAnswer | null> {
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
    if (started.status < 400) return null;
    await this.#takeBack([`/containers/${Id}?force=true`, ...made]);
    return started;
  }

  /** The reason that the box did not start matters more than a failure here. The label lets a later delete or create remove what stays. */
  async #takeBack(paths: string[]): Promise<void> {
    for (const path of paths) await this.#host.request('DELETE', path, undefined, CHANGE_WITHIN_MS).catch(() => {});
  }

  /** A create or a delete that lost its connection halfway leaves these behind. */
  async #deleteVolumes(name: string): Promise<void> {
    const { Volumes: volumes } = parsed(Volumes, await this.#call('GET', `/volumes?filters=${ownedBy(name)}`));
    for (const { Name } of volumes ?? []) await this.#call('DELETE', `/volumes/${Name}`, undefined, [404]);
  }

  /** A lost answer or a failed delete leaves a probe behind. Another computer can be reading a newer one, so only its age, by the clock of the host, shows that nobody needs it. */
  async #deleteOldProbes(madeBefore: number): Promise<void> {
    try {
      const probes = parsed(z.array(Probe), await this.#call('GET', `/containers/json?all=true&filters=${labelled('orbit.probe')}`));
      await this.#takeBack(probes.filter((probe) => isOwnProbe(probe) && probe.Created < madeBefore).map(({ Id }) => `/containers/${Id}`));
    } catch {
      /* A probe holds no files of a box, so this must not stop the user. The next create looks again. */
    }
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

  async #inspectHost(): Promise<{ version: string; hasImage: boolean; publishAddress: string | null }> {
    const [info, image] = await Promise.all([this.#call('GET', '/info'), this.#call('GET', `/images/${IMAGE}/json`, undefined, [404])]);
    const { ServerVersion, Labels } = parsed(Info, info);
    const publishAddress = (Labels ?? []).map((label) => PUBLISH_LABEL.exec(label)?.[1]).find((address) => address !== undefined) ?? null;
    return { version: ServerVersion, hasImage: image.status === 200, publishAddress };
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

  /** The label keeps every action away from containers that Orbit did not create. */
  async #rows(name?: string): Promise<Row[]> {
    return parsed(z.array(Row), await this.#call('GET', `/containers/json?all=true&filters=${ownedBy(name)}`));
  }

  async #row(name: string): Promise<Row> {
    const [row] = await this.#rows(name);
    if (!row) throw missing(name);
    return row;
  }

  async #call(method: string, path: string, body?: unknown, expected: number[] = []): Promise<EngineAnswer> {
    const answer = await this.#host.request(method, path, body, method === 'GET' ? undefined : CHANGE_WITHIN_MS);
    if (answer.status >= 400 && !expected.includes(answer.status)) throw engineFailed(answer);
    return answer;
  }
}
