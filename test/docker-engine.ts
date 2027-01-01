import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';

export type ContainerSpec = {
  Labels: Record<string, string>;
  Env: string[];
  HostConfig: { PortBindings: Record<string, { HostIp: string; HostPort: string }[]>; Tmpfs?: Record<string, string>; Mounts: { Source: string; Target: string; VolumeOptions: { Labels: Record<string, string> } }[]; CapDrop: string[]; SecurityOpt: string[]; MaskedPaths: string[]; ReadonlyPaths: string[]; NetworkMode: string };
};
type Container = { id: string; anonymous: string[]; name: string; spec: ContainerSpec; state: 'created' | 'running' | 'exited'; health: 'healthy' | 'unhealthy' | 'health: starting' };

const VOLUME_PATHS = ['/workspace', '/home/orbit'];
const isListed = (starts: Set<string>, method: string | undefined, { pathname, search }: URL) =>
  [...starts].some((start) => `${method} ${pathname.replace(/^\/v1\.\d+/, '')}${search}`.startsWith(start));

/** A stand-in for the Docker Engine API that keeps containers, volumes and networks the way the engine does. */
export class DockerEngine {
  readonly containers = new Map<string, Container>();
  readonly volumes = new Map<string, Record<string, string>>();
  readonly networks = new Map<string, unknown>();
  readonly busyPorts = new Set<string>();
  readonly asked: string[] = [];
  oldestApi = 41;
  labels: string[] = [];
  hasImage = true;
  /** An image from before Bots could work in a box has no label. */
  imageLabels: Record<string, string> = { 'orbit.tools': '1' };
  /** The image that the engine can pull, and the labels that it has. */
  published: { name: string; labels: Record<string, string> } | null = null;
  isPulled = false;
  defaultMasks = ['/proc/kcore', '/proc/scsi', '/sys/firmware', '/sys/devices/system/cpu/cpu0/thermal_throttle'];
  nextHealth: Container['health'] = 'healthy';
  broken: string | null = null;
  /** Requests that fail, for example "DELETE /volumes/". */
  readonly failing = new Set<string>();
  /** Requests that the engine carries out, but whose answer never arrives. */
  readonly losing = new Set<string>();
  before: (request: string) => Promise<void> = async () => {};
  socket = '';
  close = async (): Promise<void> => {};

  static async start(): Promise<DockerEngine> {
    const engine = new DockerEngine();
    const folder = mkdtempSync(join(tmpdir(), 'docker-engine-'));
    engine.socket = process.platform === 'win32' ? `//./pipe/skydocked-docker-${randomBytes(16).toString('hex')}` : join(folder, 'docker.sock');
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '', 'http://docker');
      void json(request)
        .catch(() => null)
        .then(async (body) => {
          await engine.before(`${request.method} ${url.pathname}`);
          const [status, answer] = engine.#answer(request.method ?? '', url, body);
          if (isListed(engine.losing, request.method, url)) return response.destroy();
          response.writeHead(status, { 'content-type': 'application/json' }).end(status === 204 || status === 304 ? undefined : JSON.stringify(answer));
        });
    });
    await once(server.listen(engine.socket), 'listening');
    engine.close = async () => {
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(folder, { recursive: true, force: true });
    };
    return engine;
  }

  get address(): string {
    return `unix://${this.socket}`;
  }

  add(name: string, spec: Partial<ContainerSpec>, state: Container['state'] = 'running'): void {
    this.containers.set(name, { id: name, anonymous: [], name, spec: spec as ContainerSpec, state, health: 'healthy' });
  }

  only(): Container {
    const [container, ...others] = this.containers.values();
    if (!container || others.length > 0) throw new Error(`expected one container, not ${this.containers.size}`);
    return container;
  }

  #answer(method: string, url: URL, body: unknown): [status: number, body: unknown] {
    this.asked.push(`${method} ${url.pathname}`);
    const refuse = (status: number, message: string): [number, unknown] => [status, { message }];
    if (this.broken !== null) return refuse(500, this.broken);
    if (method === 'GET' && url.pathname === '/version') return [200, { MinAPIVersion: `1.${this.oldestApi}` }];
    const [, api = '0', path = ''] = /^\/v1\.(\d+)(\/.*)$/.exec(url.pathname) ?? [];
    const [, kind, id = ''] = path.split('/');
    const container = this.containers.get(id) ?? [...this.containers.values()].find(({ name }) => name === id);
    if (isListed(this.failing, method, url)) return refuse(500, 'it failed on purpose');
    if (Number(api) < this.oldestApi) return refuse(400, `client version 1.${api} is too old`);

    if (method === 'GET' && path === '/info') return [200, { ServerVersion: '29.0.0', Labels: this.labels }];
    if (method === 'POST' && path === '/images/create') {
      this.isPulled = this.published !== null && `${url.searchParams.get('fromImage')}:${url.searchParams.get('tag')}` === this.published.name;
      return this.isPulled ? [200, null] : refuse(404, 'pull access denied');
    }
    if (kind === 'images' && this.published && path.startsWith(`/images/${this.published.name}/`)) {
      if (!this.isPulled) return refuse(404, 'No such image');
      if (method === 'GET') return [200, { Config: { Labels: this.published.labels } }];
      this.hasImage = true;
      this.imageLabels = this.published.labels;
      return [201, null];
    }
    if (kind === 'images') return this.hasImage && path === '/images/orbit-box:debian13/json' ? [200, { Config: { Labels: this.imageLabels } }] : refuse(404, 'No such image');
    if (method === 'POST' && path === '/networks/create') {
      const { Name } = body as { Name: string };
      if (this.networks.has(Name)) return refuse(409, 'network already exists');
      this.networks.set(Name, body);
      return [201, {}];
    }
    if (method === 'GET' && id && path === `/networks/${id}`) return this.networks.has(id) ? [200, this.networks.get(id)] : refuse(404, 'network not found');

    const { label = [] } = JSON.parse(url.searchParams.get('filters') ?? '{}') as { label?: string[] };
    const [wanted = '', value] = (label[0] ?? '').split('=');
    const isWanted = (labels: Record<string, string> = {}) => (value === undefined ? wanted in labels : labels[wanted] === value);
    if (method === 'GET' && path === '/volumes') return [200, { Volumes: [...this.volumes].filter(([, labels]) => isWanted(labels)).map(([Name]) => ({ Name })) }];
    if (method === 'DELETE' && id && path === `/volumes/${id}`) return this.volumes.delete(id) ? [204, null] : refuse(404, 'no such volume');
    if (method === 'GET' && path === '/containers/json') {
      const shown = [...this.containers.values()].filter(({ spec }) => isWanted(spec.Labels));
      /* The clock of a host can jump, so every container looks old here, even one in use. */
      return [200, shown.map(({ id: Id, name, state, health, spec }) => ({
        Id, Names: [`/${name}`], Created: 0, State: state,
        Status: state === 'running' ? `Up 2 seconds (${health})` : 'Exited (0)',
        Labels: spec.Labels,
        Mounts: spec.HostConfig?.Mounts?.map(({ Source }) => ({ Type: 'volume', Name: Source })),
      }))];
    }
    if (method === 'POST' && path === '/containers/create') {
      const name = url.searchParams.get('name') ?? '';
      if (!this.hasImage) return refuse(404, 'No such image');
      if (name && [...this.containers.values()].some((container) => container.name === name)) return refuse(409, 'name is already in use');
      const sent = body as Partial<ContainerSpec>;
      const spec = { ...sent, HostConfig: { MaskedPaths: this.defaultMasks, ReadonlyPaths: ['/proc/sys'], Mounts: [], ...sent.HostConfig } } as unknown as ContainerSpec;
      const created = randomBytes(8).toString('hex');
      const { Mounts, Tmpfs = {} } = spec.HostConfig;
      const anonymous = VOLUME_PATHS.filter((path) => !(path in Tmpfs) && !Mounts.some(({ Target }) => Target === path)).map(() => randomBytes(32).toString('hex'));
      this.containers.set(created, { id: created, anonymous, name, spec, state: 'created', health: this.nextHealth });
      for (const { Source, VolumeOptions } of Mounts) this.volumes.set(Source, VolumeOptions.Labels);
      for (const volume of anonymous) this.volumes.set(volume, {});
      return [201, { Id: created }];
    }
    if (kind !== 'containers' || !id || !container) return refuse(404, 'No such container');
    const route = `/containers/${id}`;
    if (method === 'DELETE' && path === route) {
      this.containers.delete(container.id);
      if (url.searchParams.get('v') === 'true') for (const volume of container.anonymous) this.volumes.delete(volume);
      return [204, null];
    }
    if (method === 'GET' && path === `${route}/json`) return [200, { Created: new Date().toISOString(), Config: { Env: container.spec.Env }, HostConfig: container.spec.HostConfig }];
    if (method === 'POST' && path === `${route}/stop`) {
      if (container.state !== 'running') return [304, null];
      container.state = 'exited';
      return [204, null];
    }
    if (method !== 'POST' || path !== `${route}/start`) return refuse(404, 'unknown container operation');
    if (container.state === 'running') return [304, null];
    const taken = Object.values(container.spec.HostConfig?.PortBindings ?? {}).flat().find(({ HostPort }) => this.busyPorts.has(HostPort));
    if (taken) return refuse(500, `failed to set up container networking: Bind for ${taken.HostIp}:${taken.HostPort} failed: port is already allocated`);
    container.state = 'running';
    return [204, null];
  }
}
