import { z } from 'zod';
import type { FlyConfig } from '../config.ts';
import { homeAccountOf, newBoxEnv, upstreamName, type BoxImage, type BoxProvider } from '../provider.ts';
import { eventually, orIfStatus, upstream } from './upstream.ts';

const Machine = z.object({ id: z.string(), state: z.string() });
const Volume = z.object({ id: z.string(), state: z.string() });
const Addresses = z.object({ ips: z.array(z.object({ ip: z.string() })).nullish() });
const WAIT_SECONDS = 60;
const TRIES = 60;
const GONE = ['scheduling_destroy', 'pending_destroy', 'destroying', 'destroyed'];
const isThere = ({ state }: { state: string }) => !GONE.includes(state);

/**
 * A Machine takes one volume and loses every other file when it stops, but a box keeps two folders.
 * Only root may mount them, so the box itself starts as its own user after that.
 */
export const BOOT = `set -eu
for folder in home workspace; do [ -e "/data/$folder" ] || install -d -o orbit -g orbit "/data/$folder"; done
mount --bind /data/home /home/orbit
mount --bind /data/workspace /workspace
exec setpriv --reuid=orbit --regid=orbit --init-groups env HOME=/home/orbit tini -s -- /opt/orbit/docker/orbit-box-debian13/entrypoint.sh`;

export function flyProvider(config: FlyConfig, box: BoxImage, pauseMs = 1_000): BoxProvider {
  const call = upstream('Fly.io', config.FLY_API_ORIGIN, config.FLY_API_TOKEN);
  const appPath = (id: string) => `/v1/apps/${upstreamName(id)}`;

  const machineOf = async (id: string) => {
    const machines = z.array(Machine).parse(await orIfStatus([404], [], call('GET', `${appPath(id)}/machines`)));
    return machines.find(isThere) ?? null;
  };
  const appOf = (id: string) => orIfStatus([404], null, call('GET', appPath(id)));

  const start = async (id: string, { id: machine, state }: z.infer<typeof Machine>) => {
    if (state === 'stopped' || state === 'suspended') await call('POST', `${appPath(id)}/machines/${machine}/start`);
    await call('GET', `${appPath(id)}/machines/${machine}/wait?state=started&timeout=${WAIT_SECONDS}`);
  };

  async function findOrCreateVolume(id: string): Promise<string> {
    const volumes = z.array(Volume).parse(await call('GET', `${appPath(id)}/volumes`));
    const found = volumes.find(isThere);
    if (found) return found.id;
    const created = await call('POST', `${appPath(id)}/volumes`, { name: 'box', region: config.FLY_REGION, size_gb: config.FLY_VOLUME_GB, encrypted: true });
    return Volume.parse(created).id;
  }

  async function createMachine(id: string, homeAccountId?: string): Promise<z.infer<typeof Machine>> {
    const volume = await findOrCreateVolume(id);
    const created = await call('POST', `${appPath(id)}/machines`, {
      name: upstreamName(id),
      region: config.FLY_REGION,
      config: {
        image: box.image,
        env: newBoxEnv(id, box, homeAccountId),
        processes: [{ user: 'root', exec: ['/bin/bash', '-c', BOOT] }],
        guest: { cpu_kind: 'shared', cpus: 2, memory_mb: config.FLY_MEMORY_MB },
        mounts: [{ volume, path: '/data' }],
        restart: { policy: 'on-failure', max_retries: 10 },
        services: [
          {
            protocol: 'tcp',
            internal_port: box.port,
            autostop: 'off',
            // Fly would otherwise start a suspended box again when anyone opens its address.
            autostart: false,
            ports: [
              { port: 80, handlers: ['http'], force_https: true },
              { port: 443, handlers: ['tls', 'http'] },
            ],
          },
        ],
      },
    });
    return Machine.parse(created);
  }

  return {
    async createBox(id, homeAccountId) {
      // Refuse before the app, the address and the volume cost anything.
      if (homeAccountId !== undefined) homeAccountOf(homeAccountId);
      const app = upstreamName(id);
      const isNew = (await appOf(id)) === null;
      if (isNew) await call('POST', '/v1/apps', { name: app, org_slug: config.FLY_ORG, network: app });
      const { ips } = Addresses.parse(await call('GET', `${appPath(id)}/ip_assignments`));
      if (!ips?.length) await call('POST', `${appPath(id)}/ip_assignments`, { type: 'shared_v4' });
      await start(id, (await machineOf(id)) ?? (await createMachine(id, homeAccountId)));
      return { url: `https://${app}.fly.dev` };
    },
    async startBox(id) {
      const machine = await machineOf(id);
      if (!machine) throw new Error(`Fly.io has no Machine for box ${id}`);
      await start(id, machine);
    },
    async stopBox(id) {
      const machine = await machineOf(id);
      if (!machine || machine.state === 'stopped') return;
      await call('POST', `${appPath(id)}/machines/${machine.id}/stop`);
      const isOff = async () => (await machineOf(id))?.state === 'stopped';
      if (!(await eventually(isOff, TRIES, pauseMs))) throw new Error(`the Fly.io Machine of box ${id} did not stop`);
    },
    async destroyBox(id) {
      await orIfStatus([404], null, call('DELETE', `${appPath(id)}?force=true`));
      if (!(await eventually(async () => (await appOf(id)) === null, TRIES, pauseMs))) throw new Error(`Fly.io did not delete the app of box ${id}`);
    },
  };
}
