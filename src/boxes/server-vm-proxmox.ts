import { z } from 'zod';
import { conflict, DISK_BYTES, guestIPv4, markerOf, MEMORY_MIB, pending, request, setting, VCPUS, waitForJob, unfinished, type Machine, type Management } from './server-vm-api.js';
import type { Server } from './server-vm-tls.js';
import { BoxError, type BoxState } from './types.js';
import { seedIso } from './vm-seed.js';

const NODE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const STORAGE = /^[A-Za-z][A-Za-z0-9._-]*[A-Za-z0-9]$/;
const BRIDGE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const IMAGE = /^[A-Za-z][A-Za-z0-9._-]*[A-Za-z0-9]:import\/[^\s,/]+\.(?:qcow2|raw|vmdk)$/;
const TOKEN = /^[^\s@!=]+@[^\s@!=]+![^\s!=]+=\S+$/;

const VM_PRIVILEGES = [
  'VM.Allocate', 'VM.Audit', 'VM.Config.CDROM', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.HWType',
  'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options', 'VM.GuestAgent.Audit', 'VM.PowerMgmt',
];

const Nodes = z.array(z.object({ node: z.string(), status: z.string().optional() }));
const Volumes = z.array(z.object({ volid: z.string() }));
const Storages = z.array(z.object({ storage: z.string(), content: z.string(), active: z.number().optional() }));
const Bridges = z.array(z.object({ iface: z.string() }));
const Permissions = z.record(z.string(), z.record(z.string(), z.number()));
const NodeVms = z.array(z.object({ vmid: z.coerce.number().int(), name: z.string().optional() }));
const ClusterVms = z.array(z.object({ vmid: z.number().int(), name: z.string().optional(), node: z.string(), type: z.string() }));
const Config = z.object({ name: z.string().optional(), description: z.string().optional(), net0: z.string().optional() });
const Current = z.object({ status: z.string(), qmpstatus: z.string().optional(), lock: z.string().optional(), maxdisk: z.number().optional() });
const Task = z.object({ status: z.string(), exitstatus: z.string().optional() });
const ActiveTasks = z.array(z.object({ user: z.string() }));
const Interfaces = z.object({
  result: z.array(z.object({
    'hardware-address': z.string().optional(),
    'ip-addresses': z.array(z.object({ 'ip-address': z.string() })).optional(),
  })),
});

function stateOf({ status, qmpstatus, lock }: z.infer<typeof Current>): BoxState {
  if (lock === 'create') return 'starting';
  if (status === 'stopped') return 'stopped';
  return status === 'running' && (qmpstatus ?? 'running') === 'running' ? 'running' : 'unhealthy';
}

/** Proxmox VE 8.4 and later, through https://pve.proxmox.com/pve-docs/api-viewer/ */
export function proxmox(server: Server, settings: Record<string, string>, token: string): Management {
  if (!TOKEN.test(token)) throw new BoxError('host_denied', 'Enter the Proxmox API token as user@realm!name=secret.');
  const node = setting(settings, 'node', NODE, 'It is the name of the Proxmox node.');
  const storage = setting(settings, 'storage', STORAGE, 'It is the name of the Proxmox storage for VM disks.');
  const image = setting(settings, 'image', IMAGE, 'It is an import volume such as local:import/debian.qcow2.');
  const bridge = setting({ bridge: settings.bridge || 'vmbr0' }, 'bridge', BRIDGE, 'It is the name of a bridge on the node.');
  const library = image.slice(0, image.indexOf(':'));
  const here = `/nodes/${node}`;

  async function call(method: string, path: string, body?: FormData | object): Promise<unknown> {
    const answer = await request(server, `/api2/json${path}`, method, { authorization: `PVEAPIToken=${token}` }, body);
    return z.object({ data: z.unknown() }).parse(answer).data;
  }

  /** Changes answer with the id of a task, whose name starts with the node that runs it. */
  async function run(method: string, path: string, body?: FormData | object): Promise<void> {
    const task = z.string().nullish().parse(await call(method, path, body));
    if (!task) return;
    const status = `/nodes/${setting({ node: task.split(':')[1] ?? '' }, 'node', NODE, '')}/tasks/${encodeURIComponent(task)}/status`;
    let result: z.infer<typeof Task> | undefined;
    await waitForJob(async () => {
      result = Task.parse(await call('GET', status));
      return result.status === 'stopped';
    });
    if (!/^(?:OK|WARNINGS)/.test(result?.exitstatus ?? '')) throw new BoxError('engine_failed', 'Proxmox could not finish the task. Open the task log of the node for the reason.');
  }

  const seedOf = (id: string) => `${library}:iso/skydocked-${id}.iso`;
  const volumes = async (content: string) => Volumes.parse(await call('GET', `${here}/storage/${library}/content?content=${content}`)).map(({ volid }) => volid);
  const removeSeed = (id: string) => run('DELETE', `${here}/storage/${library}/content/${encodeURIComponent(seedOf(id))}`);

  /** The node knows a new VM at once. The cluster list lags, but it finds a VM that moved to another node. */
  async function named(id: string): Promise<{ vmid: number; node: string }[]> {
    const local = NodeVms.parse(await call('GET', `${here}/qemu`)).map((vm) => ({ ...vm, node }));
    const cluster = ClusterVms.parse(await call('GET', '/cluster/resources?type=vm')).filter(({ type }) => type === 'qemu');
    return [...new Map([...cluster, ...local].filter(({ name }) => name === id).map((vm) => [vm.vmid, { vmid: vm.vmid, node: vm.node }])).values()];
  }

  async function allocate(config: object): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      const vmid = z.coerce.number().int().parse(await call('GET', '/cluster/nextid'));
      try {
        await run('POST', `${here}/qemu`, { vmid, ...config });
        return `${here}/qemu/${vmid}`;
      } catch (error) {
        /* Another client can take the number between the two calls. */
        const isTaken = Number(await call('GET', '/cluster/nextid')) !== vmid;
        if (!isTaken || attempt === 3 || !(error instanceof BoxError) || error.kind !== 'engine_failed') throw error;
      }
    }
  }

  /** During the import the new VM has neither its name nor its marker yet. */
  async function isCreating(): Promise<boolean> {
    const tasks = ActiveTasks.parse(await call('GET', `${here}/tasks?source=active&typefilter=qmcreate`));
    return tasks.some(({ user }) => user === token.slice(0, token.indexOf('=')));
  }

  function machine(id: string, path: string, state: BoxState, mac: string | undefined): Machine {
    return {
      state,
      start: () => run('POST', `${path}/status/start`),
      stop: (now) => (now ? run('POST', `${path}/status/stop`) : run('POST', `${path}/status/shutdown`, { timeout: 60, forceStop: 1 })),
      async remove() {
        await run('DELETE', `${path}?purge=1`);
        if ((await volumes('iso')).includes(seedOf(id))) await removeSeed(id);
      },
      async guest() {
        const answer = await call('GET', `${path}/agent/network-get-interfaces`).catch((error: unknown) => {
          /* Proxmox answers 500 until the guest agent runs. */
          if (error instanceof BoxError && error.kind === 'engine_failed') pending();
          throw error;
        });
        const { result } = Interfaces.parse(answer);
        /* The guest also has the bridges of Docker, which this computer cannot reach. */
        const own = result.find((entry) => mac !== undefined && entry['hardware-address']?.toLowerCase() === mac);
        const hostname = own?.['ip-addresses']?.map((entry) => entry['ip-address']).find(guestIPv4);
        return hostname === undefined ? pending() : { hostname, port: 22 };
      },
    };
  }

  const api: Management = {
    async check() {
      const nodes = Nodes.parse(await call('GET', '/nodes'));
      if (!nodes.some((entry) => entry.node === node && entry.status !== 'offline')) throw new BoxError('engine_failed', `Proxmox has no node ${node} that is online.`);
      const granted = async (path: string, wanted: string[]) => {
        const map = Permissions.parse(await call('GET', `/access/permissions?path=${encodeURIComponent(path)}`));
        const missing = wanted.filter((privilege) => map[path]?.[privilege] === undefined);
        if (missing.length > 0) throw new BoxError('host_denied', `The Proxmox token has no ${missing.join(', ')} on ${path}.`);
      };
      await granted('/vms', VM_PRIVILEGES);
      await granted(`/storage/${storage}`, ['Datastore.AllocateSpace']);
      await granted(`/storage/${library}`, ['Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate']);

      const storages = Storages.parse(await call('GET', `${here}/storage`));
      const accepts = (name: string, content: string) => storages.some((entry) => entry.storage === name && entry.active === 1 && entry.content.split(',').includes(content));
      if (!accepts(storage, 'images')) throw new BoxError('engine_failed', `The storage ${storage} is offline or does not accept disk images.`);
      if (!accepts(library, 'iso')) throw new BoxError('engine_failed', `The storage ${library} is offline or does not accept ISO images.`);
      if (!(await volumes('import')).includes(image)) throw new BoxError('image_missing', `Proxmox has no image ${image}. Download a cloud image to the import content of that storage.`);
      const bridges = Bridges.parse(await call('GET', `${here}/network?type=any_bridge`));
      if (!bridges.some(({ iface }) => iface === bridge)) throw new BoxError('engine_failed', `The node has no bridge ${bridge}, or the token has no SDN.Use on it.`);
    },

    async create(id, userData) {
      const form = new FormData();
      form.set('content', 'iso');
      form.set('filename', new Blob([Uint8Array.from(seedIso(id, userData))]), `skydocked-${id}.iso`);
      await run('POST', `${here}/storage/${library}/upload`, form);
      const path = await allocate({
        name: id,
        description: markerOf(id),
        ostype: 'l26',
        cpu: 'x86-64-v2-AES',
        cores: VCPUS,
        memory: MEMORY_MIB,
        agent: 'enabled=1',
        scsihw: 'virtio-scsi-single',
        scsi0: `${storage}:0,import-from=${image},discard=on`,
        ide2: `${seedOf(id)},media=cdrom`,
        boot: 'order=scsi0',
        net0: `virtio,bridge=${bridge}`,
        serial0: 'socket',
      });
      const { maxdisk = 0 } = Current.parse(await call('GET', `${path}/status/current`));
      if (maxdisk < DISK_BYTES) await run('PUT', `${path}/resize`, { disk: 'scsi0', size: `${DISK_BYTES / 1024 ** 3}G` });
      await run('POST', `${path}/status/start`);
    },

    async find(id) {
      const [vm, ...others] = await named(id);
      if (others.length > 0) conflict();
      if (vm) {
        const path = `/nodes/${setting({ node: vm.node }, 'node', NODE, '')}/qemu/${vm.vmid}`;
        const { description, net0 } = Config.parse(await call('GET', `${path}/config`));
        if (description?.trim() !== markerOf(id)) conflict();
        const mac = /=((?:[0-9A-F]{2}:){5}[0-9A-F]{2})(?:,|$)/i.exec(net0 ?? '')?.[1]?.toLowerCase();
        return machine(id, path, stateOf(Current.parse(await call('GET', `${path}/status/current`))), mac);
      }
      if (!(await volumes('iso')).includes(seedOf(id))) return undefined;
      return {
        ...unfinished,
        async remove() {
          await waitForJob(async () => !await isCreating());
          const late = (await named(id)).length > 0 ? await api.find(id) : undefined;
          if (!late) return removeSeed(id);
          if (late.state !== 'stopped') await late.stop(true);
          await late.remove();
        },
      };
    },
  };
  return api;
}
