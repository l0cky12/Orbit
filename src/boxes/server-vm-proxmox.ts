import { z } from 'zod';
import { conflict, DISK_BYTES, guestIPv4, markerOf, MEMORY_MIB, pending, request, setting, VCPUS, waitForJob, unfinished, type Machine, type Management } from './server-vm-api.js';
import type { Server } from './server-vm-tls.js';
import { BoxError, type BoxState } from './types.js';
import { debianImage, DOWNLOAD_WITHIN_MS, inTurn } from './vm-image.js';
import { seedIso } from './vm-seed.js';

const NODE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const STORAGE = /^[A-Za-z][A-Za-z0-9._-]*[A-Za-z0-9]$/;
const BRIDGE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const IMAGE = /^[A-Za-z][A-Za-z0-9._-]*[A-Za-z0-9]:import\/[^\s,/]+\.(?:qcow2|raw|vmdk)$/;
const DEBIAN_FILE = 'skydocked-debian-13.qcow2';
/** The storage types that keep their content as files, which images and ISO files need. */
const FILE_STORAGES = ['dir', 'btrfs', 'nfs', 'cifs', 'cephfs'];
const TOKEN = /^[^\s@!=]+@[^\s@!=]+![^\s!=]+=\S+$/;

const VM_PRIVILEGES = [
  'VM.Allocate', 'VM.Audit', 'VM.Config.CDROM', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.HWType',
  'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options', 'VM.GuestAgent.Audit', 'VM.PowerMgmt',
];

const Nodes = z.array(z.object({ node: z.string(), status: z.string().optional() }));
const Volumes = z.array(z.object({ volid: z.string() }));
const Storage = z.object({ storage: z.string(), type: z.string(), content: z.string(), active: z.number().optional(), avail: z.number().optional() });
type Storage = z.infer<typeof Storage>;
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

const accepts = ({ content, active }: Storage, ...wanted: string[]) => active === 1 && wanted.every((each) => content.split(',').includes(each));
const listed = (storages: Storage[]) => storages.map(({ storage, content, active }) => `${storage} (${active === 1 ? content.replaceAll(',', ', ') : 'offline'})`).join('; ');

function diskStorage(storages: Storage[], library: string): string {
  /* A disk is better kept apart from the files, and the emptiest storage lasts longest. */
  const [best] = storages.filter((each) => accepts(each, 'images'))
    .sort((a, b) => Number(a.storage === library) - Number(b.storage === library) || (b.avail ?? 0) - (a.avail ?? 0));
  if (!best) throw new BoxError('engine_failed', `No active Proxmox storage accepts disk images. It has these: ${listed(storages)}. In Datacenter > Storage, add Disk image to the content of one.`);
  return best.storage;
}

function fileStorage(storages: Storage[]): string {
  /* By name, so that the next VM finds the image in the same place. */
  const byName = storages.toSorted((a, b) => a.storage.localeCompare(b.storage));
  const best = byName.find((each) => accepts(each, 'import', 'iso'));
  if (best) return best.storage;
  const nearest = byName.filter(({ type, active }) => active === 1 && FILE_STORAGES.includes(type)).sort((a, b) => Number(accepts(b, 'iso')) - Number(accepts(a, 'iso')))[0];
  if (!nearest) throw new BoxError('engine_failed', 'Proxmox has no storage for the image. In Datacenter > Storage, add a storage of the type Directory with the content Import and ISO image.');
  const missing = [...(accepts(nearest, 'import') ? [] : ['Import']), ...(accepts(nearest, 'iso') ? [] : ['ISO image'])].join(' and ');
  throw new BoxError('engine_failed', `Skydocked needs a Proxmox storage for its image. In Datacenter > Storage, edit ${nearest.storage} and add ${missing} to its content.`);
}

function stateOf({ status, qmpstatus, lock }: z.infer<typeof Current>): BoxState {
  if (lock === 'create') return 'starting';
  if (status === 'stopped') return 'stopped';
  return status === 'running' && (qmpstatus ?? 'running') === 'running' ? 'running' : 'unhealthy';
}

/** Proxmox VE 8.4 and later, through https://pve.proxmox.com/pve-docs/api-viewer/ */
export function proxmox(server: Server, settings: Record<string, string>, token: string): Management {
  if (!TOKEN.test(token)) throw new BoxError('host_denied', 'Enter the Proxmox API token as user@realm!name=secret.');
  const optional = (name: string, pattern: RegExp, wanted: string) => (settings[name] ? setting(settings, name, pattern, wanted) : undefined);
  const wantedNode = optional('node', NODE, 'It is the name of the Proxmox node.');
  const wantedStorage = optional('storage', STORAGE, 'It is the name of the Proxmox storage for VM disks.');
  const wantedImage = optional('image', IMAGE, 'It is an import volume such as local:import/debian.qcow2.');
  const bridge = optional('bridge', BRIDGE, 'It is the name of a bridge on the node.') ?? 'vmbr0';

  async function call(method: string, path: string, body?: FormData | object): Promise<unknown> {
    const answer = await request(server, `/api2/json${path}`, method, { authorization: `PVEAPIToken=${token}` }, body);
    return z.object({ data: z.unknown() }).parse(answer).data;
  }

  /** Changes answer with the id of a task, whose name starts with the node that runs it. */
  async function run(method: string, path: string, body?: FormData | object, withinMs?: number): Promise<void> {
    const task = z.string().nullish().parse(await call(method, path, body));
    if (!task) return;
    const status = `/nodes/${setting({ node: task.split(':')[1] ?? '' }, 'node', NODE, '')}/tasks/${encodeURIComponent(task)}/status`;
    let result: z.infer<typeof Task> | undefined;
    await waitForJob(async () => {
      result = Task.parse(await call('GET', status));
      return result.status === 'stopped';
    }, withinMs);
    if (!/^(?:OK|WARNINGS)/.test(result?.exitstatus ?? '')) throw new BoxError('engine_failed', 'Proxmox could not finish the task. Open the task log of the node for the reason.');
  }

  const storagesOf = async (node: string) => z.array(Storage).parse(await call('GET', `/nodes/${node}/storage`));
  const volumes = async (node: string, storage: string, content: string) =>
    Volumes.parse(await call('GET', `/nodes/${node}/storage/${storage}/content?content=${content}`)).map(({ volid }) => volid);

  async function nodes(): Promise<string[]> {
    if (wantedNode !== undefined) return [wantedNode];
    return Nodes.parse(await call('GET', '/nodes')).filter(({ status }) => status !== 'offline').map(({ node }) => setting({ node }, 'node', NODE, ''));
  }

  /** Where a new VM goes. The user names only what Skydocked cannot find out. */
  async function place() {
    const [node, ...others] = await nodes();
    if (node === undefined) throw new BoxError('engine_failed', 'Proxmox has no node that is online.');
    if (others.length > 0) throw new BoxError('engine_failed', `Proxmox has more than one node. Enter one of these in the node setting: ${[node, ...others].join(', ')}.`);
    const storages = await storagesOf(node);
    if (storages.length === 0) throw new BoxError('host_denied', 'The Proxmox token can see no storage. Give its role the privileges on /storage.');
    const library = wantedImage ? wantedImage.slice(0, wantedImage.indexOf(':')) : fileStorage(storages);
    const storage = wantedStorage ?? diskStorage(storages, library);
    const can = (name: string, content: string) => storages.some((each) => each.storage === name && accepts(each, content));
    if (!can(storage, 'images')) throw new BoxError('engine_failed', `The storage ${storage} is offline or does not accept disk images. Proxmox has these: ${listed(storages)}.`);
    if (!can(library, 'iso')) throw new BoxError('engine_failed', `The storage ${library} is offline or does not accept ISO images.`);
    return { node, storage, library, image: wantedImage ?? `${library}:import/${DEBIAN_FILE}` };
  }

  async function download({ node, library, image }: Awaited<ReturnType<typeof place>>): Promise<void> {
    const isThere = async () => (await volumes(node, library, 'import')).includes(image);
    if (await isThere()) return;
    const { url, sha512 } = await debianImage('qcow2');
    /* Proxmox writes to a temporary name and renames the file after it checked the sum. */
    await run('POST', `/nodes/${node}/storage/${library}/download-url`, { content: 'import', filename: DEBIAN_FILE, url, checksum: sha512, 'checksum-algorithm': 'sha512' }, DOWNLOAD_WITHIN_MS).catch(async (error: unknown) => {
      if (await isThere()) return;
      throw error instanceof BoxError && error.kind === 'engine_failed'
        ? new BoxError('image_missing', 'Proxmox could not download the Debian image. Check the internet connection of the node and the free space of its storage. The task log of the node has the reason.')
        : error;
    });
  }

  const seedOf = (id: string) => `skydocked-${id}.iso`;
  async function seeds(id: string): Promise<string[]> {
    const paths: string[] = [];
    for (const node of await nodes()) {
      for (const each of await storagesOf(node)) {
        if (!accepts(each, 'iso')) continue;
        const volume = `${each.storage}:iso/${seedOf(id)}`;
        if ((await volumes(node, each.storage, 'iso')).includes(volume)) paths.push(`/nodes/${node}/storage/${each.storage}/content/${encodeURIComponent(volume)}`);
      }
    }
    return paths;
  }
  /** Nodes can share a storage, so each deletion looks again. */
  async function removeSeeds(id: string): Promise<void> {
    for (let [path] = await seeds(id); path !== undefined; [path] = await seeds(id)) await run('DELETE', path);
  }

  /** A node knows a new VM at once. The cluster list lags, but it finds a VM that moved to another node. */
  async function named(id: string): Promise<{ vmid: number; node: string }[]> {
    const known = ClusterVms.parse(await call('GET', '/cluster/resources?type=vm')).filter(({ type }) => type === 'qemu');
    for (const node of await nodes()) known.push(...NodeVms.parse(await call('GET', `/nodes/${node}/qemu`)).map((vm) => ({ ...vm, node, type: 'qemu' })));
    return [...new Map(known.filter(({ name }) => name === id).map((vm) => [vm.vmid, { vmid: vm.vmid, node: vm.node }])).values()];
  }

  async function allocate(here: string, config: object): Promise<string> {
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
    for (const node of await nodes()) {
      const tasks = ActiveTasks.parse(await call('GET', `/nodes/${node}/tasks?source=active&typefilter=qmcreate`));
      if (tasks.some(({ user }) => user === token.slice(0, token.indexOf('=')))) return true;
    }
    return false;
  }

  function machine(id: string, path: string, state: BoxState, mac: string | undefined): Machine {
    return {
      state,
      start: () => run('POST', `${path}/status/start`),
      stop: (now) => (now ? run('POST', `${path}/status/stop`) : run('POST', `${path}/status/shutdown`, { timeout: 60, forceStop: 1 })),
      async remove() {
        await run('DELETE', `${path}?purge=1`);
        await removeSeeds(id);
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
      const known = Nodes.parse(await call('GET', '/nodes'));
      if (wantedNode !== undefined && !known.some(({ node, status }) => node === wantedNode && status !== 'offline')) throw new BoxError('engine_failed', `Proxmox has no node ${wantedNode} that is online.`);
      const granted = async (path: string, wanted: string[]) => {
        const map = Permissions.parse(await call('GET', `/access/permissions?path=${encodeURIComponent(path)}`));
        const missing = wanted.filter((privilege) => map[path]?.[privilege] === undefined);
        if (missing.length > 0) throw new BoxError('host_denied', `The Proxmox token has no ${missing.join(', ')} on ${path}.`);
      };
      await granted('/vms', VM_PRIVILEGES);
      const { node, storage, library, image } = await place();
      await granted(`/storage/${storage}`, ['Datastore.AllocateSpace']);
      await granted(`/storage/${library}`, ['Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate']);

      if (wantedImage === undefined) await granted(`/nodes/${node}`, ['Sys.AccessNetwork']);
      else if (!(await volumes(node, library, 'import')).includes(image)) throw new BoxError('image_missing', `Proxmox has no image ${image}. Leave the image setting empty, and Skydocked downloads one.`);
      const bridges = Bridges.parse(await call('GET', `/nodes/${node}/network?type=any_bridge`));
      if (!bridges.some(({ iface }) => iface === bridge)) throw new BoxError('engine_failed', `The node has no bridge ${bridge}, or the token has no SDN.Use on it.`);
    },

    async create(id, userData) {
      const chosen = await place();
      const { node, storage, library, image } = chosen;
      const here = `/nodes/${node}`;
      if (wantedImage === undefined) await inTurn(JSON.stringify([server.origin, node, library]), () => download(chosen));
      const form = new FormData();
      form.set('content', 'iso');
      form.set('filename', new Blob([Uint8Array.from(seedIso(id, userData))]), seedOf(id));
      await run('POST', `${here}/storage/${library}/upload`, form);
      const path = await allocate(here, {
        name: id,
        description: markerOf(id),
        ostype: 'l26',
        cpu: 'x86-64-v2-AES',
        cores: VCPUS,
        memory: MEMORY_MIB,
        agent: 'enabled=1',
        scsihw: 'virtio-scsi-single',
        scsi0: `${storage}:0,import-from=${image},discard=on`,
        ide2: `${library}:iso/${seedOf(id)},media=cdrom`,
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
      if ((await seeds(id)).length === 0) return undefined;
      return {
        ...unfinished,
        async remove() {
          await waitForJob(async () => !await isCreating());
          const late = (await named(id)).length > 0 ? await api.find(id) : undefined;
          if (!late) return removeSeeds(id);
          if (late.state !== 'stopped') await late.stop(true);
          await late.remove();
        },
      };
    },
  };
  return api;
}
