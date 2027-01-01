import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { errorMessage } from '../logger.js';
import { CloudApi, type Send } from './byo-api.js';
import {
  alreadyExists,
  ByoError,
  connectionTo,
  noSuchBox,
  type BoxConnection,
  type BoxState,
  type BoxTokens,
  type ByoBox,
  type ByoBoxProvider,
  type ByoBoxSpec,
} from './byo-types.js';

const API = 'https://api.machines.dev/v1';
const PORT = 8080;
const VOLUME_GB = 10;
const APP = /^(?:skydocked|orbit)-box-(.+)-[0-9a-f]{8}$/;
const GUESTS: Record<string, { cpus: number; memory_mb: number }> = {
  '1x-1gb': { cpus: 1, memory_mb: 1024 },
  '2x-2gb': { cpus: 2, memory_mb: 2048 },
};

/* A Machine takes one volume and loses every other file when it stops, but the box keeps two folders. Only root may mount, so the box itself starts as orbit after that. */
const BOOT = `set -eu
for folder in home workspace; do [ -e "/data/$folder" ] || install -d -o orbit -g orbit "/data/$folder"; done
mount --bind /data/home /home/orbit
mount --bind /data/workspace /workspace
exec setpriv --reuid=orbit --regid=orbit --init-groups env HOME=/home/orbit tini -s -- /opt/orbit/docker/orbit-box-debian13/entrypoint.sh`;

const STATES: Record<string, BoxState> = {
  pending: 'starting',
  created: 'starting',
  starting: 'starting',
  replacing: 'starting',
  migrating: 'starting',
  started: 'running',
  stopping: 'stopping',
  suspending: 'stopping',
  stopped: 'stopped',
  suspended: 'stopped',
};

const Anything = z.unknown();
const TokenInfo = z.object({ tokens: z.array(z.object({ org_slug: z.string().optional(), apps: z.array(z.string()).nullish() })).nullish() });
const Apps = z.object({ apps: z.array(z.object({ name: z.string(), network: z.string().optional() })).nullish() });
const Machine = z.object({
  id: z.string(),
  state: z.string(),
  region: z.string(),
  config: z.object({ guest: z.object({ cpus: z.number(), memory_mb: z.number() }).nullish() }).nullish(),
});
type Machine = z.infer<typeof Machine>;
const WholeMachine = z.object({ config: z.looseObject({ services: z.array(z.looseObject({ autostop: z.unknown(), min_machines_running: z.unknown() })) }) });
const Volume = z.object({ id: z.string() });
const SecretsSaved = z.object({ version: z.number() });

const TOKEN_SCHEME = /^(?:FlyV1|Bearer)\s+/i;
export const readFlyToken = (text: string) => text.trim().replace(TOKEN_SCHEME, '');
const authorizationOf = (token: string) => `${/^fm\d/.test(token) ? 'FlyV1' : 'Bearer'} ${token}`;

const nameOf = (app: string) => APP.exec(app)?.[1];
const sizeOf = (guest: { cpus: number; memory_mb: number } | null | undefined) =>
  Object.keys(GUESTS).find((id) => GUESTS[id]?.cpus === guest?.cpus && GUESTS[id]?.memory_mb === guest?.memory_mb) ?? null;

function machineFor(image: string, volume: string, guest: { cpus: number; memory_mb: number }) {
  return {
    image,
    guest: { cpu_kind: 'shared', ...guest },
    env: { ORBIT_BOX_PORT: String(PORT) },
    mounts: [{ volume, path: '/data' }],
    processes: [{ user: 'root', exec: ['/bin/bash', '-c', BOOT] }],
    restart: { policy: 'on-failure', max_retries: 10 },
    services: [
      {
        protocol: 'tcp',
        internal_port: PORT,
        autostop: 'stop',
        autostart: true,
        min_machines_running: 0,
        ports: [
          { port: 443, handlers: ['tls', 'http'] },
          { port: 80, handlers: ['http'], force_https: true },
        ],
      },
    ],
  };
}

type Found = { app: string; machine: Machine | null };

/** Each box is a Fly app of its own, so deleting the app deletes everything that costs money. Fly.io holds the whole list of boxes. */
export class FlyProvider implements ByoBoxProvider {
  readonly #api: CloudApi;
  readonly #image: string;
  readonly #tokens: BoxTokens;

  constructor({ token, image, tokens, redact, send }: { token: string; image: string; tokens: BoxTokens; redact: (text: string) => string; send: Send }) {
    this.#api = new CloudApi({ label: 'Fly.io', baseUrl: API, authorization: authorizationOf(token), redact, send });
    this.#image = image;
    this.#tokens = tokens;
  }

  async checkToken(): Promise<void> {
    await this.#organization();
  }

  async listBoxes(): Promise<ByoBox[]> {
    const apps = await this.#apps();
    return Promise.all(apps.map(async (app) => boxOf({ app, machine: await this.#machine(app) })));
  }

  async createBox({ name, region, size }: ByoBoxSpec): Promise<ByoBox> {
    const guest = GUESTS[size];
    if (!guest) throw new ByoError('invalid', `Fly.io has no size ${size}`);
    if ((await this.#apps()).some((app) => nameOf(app) === name)) throw alreadyExists(name);
    const boxToken = await this.#tokens.create(name);
    const app = `skydocked-box-${name}-${randomBytes(4).toString('hex')}`;
    /* A network of its own keeps the box away from the other apps of the user. */
    await this.#api.call('POST', '/apps', Anything, { name: app, org_slug: await this.#organization(), network: app });
    try {
      /* Two computers can both find the name free, and Fly.io accepts both apps. The one that sees the other gives way. */
      if ((await this.#apps()).some((other) => other !== app && nameOf(other) === name)) throw alreadyExists(name);
      const { version } = await this.#api.call('POST', `/apps/${app}/secrets`, SecretsSaved, { values: { ORBIT_BOX_TOKEN: boxToken } });
      for (const type of ['v6', 'shared_v4']) await this.#api.call('POST', `/apps/${app}/ip_assignments`, Anything, { type });
      const volume = await this.#api.call('POST', `/apps/${app}/volumes`, Volume, { name: 'box', region, size_gb: VOLUME_GB, compute: { cpu_kind: 'shared', ...guest } });
      const machine = await this.#api.call('POST', `/apps/${app}/machines`, Machine, { name: 'box', region, min_secrets_version: version, config: machineFor(this.#image, volume.id, guest) });
      return boxOf({ app, machine });
    } catch (error) {
      throw await this.#undo(app, name, error);
    }
  }

  async startBox(name: string): Promise<ByoBox> {
    return this.#change(name, 'start', ['running', 'starting']);
  }

  async stopBox(name: string): Promise<ByoBox> {
    return this.#change(name, 'stop', ['stopped', 'stopping']);
  }

  async destroyBox(name: string): Promise<void> {
    for (const app of await this.#apps()) if (nameOf(app) === name) await this.#deleteApp(app);
    await this.#tokens.forget(name);
  }

  async status(name: string): Promise<ByoBox> {
    return boxOf(await this.#find(name));
  }

  /** It also answers for a box that sleeps, because opening the address wakes it. */
  async connectUrl(name: string): Promise<BoxConnection> {
    const { app } = await this.#find(name);
    return connectionTo(`https://${app}.fly.dev`, await this.#tokens.get(name));
  }

  /** Fly.io takes a whole config and no part of one, so this sends back what it gave with other sleep settings. The machine restarts when they change. */
  async setAlwaysOn(name: string, on: boolean): Promise<void> {
    const { app, machine } = await this.#find(name);
    if (!machine) throw new ByoError('failed', `Fly.io did not finish creating ${name}. Destroy it, then create it again.`);
    const path = `/apps/${app}/machines/${machine.id}`;
    const { config } = await this.#api.call('GET', path, WholeMachine);
    const wanted = { autostop: on ? 'off' : 'stop', min_machines_running: on ? 1 : 0 };
    if (config.services.every((service) => service.autostop === wanted.autostop && service.min_machines_running === wanted.min_machines_running)) return;
    await this.#api.call('POST', path, Anything, { config: { ...config, services: config.services.map((service) => ({ ...service, ...wanted })) } });
  }

  async #organization(): Promise<string> {
    const { tokens } = await this.#api.call('GET', '/tokens/current', TokenInfo);
    const slugs = new Set((tokens ?? []).filter(({ apps }) => !apps?.length).flatMap(({ org_slug }) => org_slug ?? []));
    const [slug] = slugs;
    if (slug === undefined || slugs.size > 1) throw new ByoError('token_refused', 'This is not a token for one Fly.io organization. Create an organization token, then paste it here.');
    return slug;
  }

  /** Only a box has a network with the name of its app, so an app of the user with a similar name is never touched. */
  async #apps(): Promise<string[]> {
    const { apps } = await this.#api.call('GET', `/apps?org_slug=${encodeURIComponent(await this.#organization())}`, Apps);
    return (apps ?? []).filter(({ name, network }) => APP.test(name) && network === name).map(({ name }) => name).sort();
  }

  async #machine(app: string): Promise<Machine | null> {
    const [machine] = await this.#api.call('GET', `/apps/${app}/machines`, z.array(Machine));
    return machine ?? null;
  }

  async #find(name: string): Promise<Found> {
    const app = (await this.#apps()).find((each) => nameOf(each) === name);
    if (app === undefined) throw noSuchBox(name);
    return { app, machine: await this.#machine(app) };
  }

  async #change(name: string, action: 'start' | 'stop', done: BoxState[]): Promise<ByoBox> {
    const found = await this.#find(name);
    if (!found.machine) throw new ByoError('failed', `Fly.io did not finish creating ${name}. Destroy it, then create it again.`);
    if (done.includes(boxOf(found).state)) return boxOf(found);
    await this.#api.call('POST', `/apps/${found.app}/machines/${found.machine.id}/${action}`, Anything);
    return boxOf({ app: found.app, machine: await this.#machine(found.app) });
  }

  async #deleteApp(app: string): Promise<void> {
    try {
      await this.#api.call('DELETE', `/apps/${app}?force=true`, Anything);
    } catch (error) {
      if (!(error instanceof ByoError && error.kind === 'missing')) throw error;
    }
  }

  async #undo(app: string, name: string, cause: unknown): Promise<unknown> {
    try {
      await this.#deleteApp(app);
      await this.#tokens.forget(name);
      return cause;
    } catch {
      return new ByoError('failed', `${errorMessage(cause)}. Skydocked could not remove what it had created, so destroy the box in the list to stop its cost.`);
    }
  }
}

function boxOf({ app, machine }: Found): ByoBox {
  const state = machine === null ? 'unhealthy' : (STATES[machine.state] ?? 'unhealthy');
  return { name: nameOf(app) ?? app, state, region: machine?.region ?? null, size: sizeOf(machine?.config?.guest) };
}
