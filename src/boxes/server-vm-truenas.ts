import { randomInt } from 'node:crypto';
import { WebSocket } from 'undici';
import { z } from 'zod';
import { conflict, DISK_BYTES, guestIPv4, markerOf, MEMORY_MIB, pending, request, setting, unfinished, VCPUS, waitForJob, type Management } from './server-vm-api.js';
import type { Server } from './server-vm-tls.js';
import { BoxError, type BoxState } from './types.js';
import { seedIso } from './vm-seed.js';

/* The versioned path keeps the shapes of 25.10 on later releases. */
/* TrueNAS 25.10.3 loses the values that a request leaves out when it translates from an older version of its API, and then refuses the request. */
const API = '/api/current';
const DATASET = /^[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*$/;
const IMAGE = /^\/mnt\/[^\x00-\x1f{}]+\.(?:qcow2|qed|raw|vdi|vhdx|vmdk)$/;
const FORWARD = /hostfwd=tcp:([0-9.]+):(\d+)-:22(?=,|\s|$)/;
const CALL_WITHIN_MS = 120_000;
const EACCES = 13;
const ENOTAUTHENTICATED = 207;

const Reply = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), data: z.object({ error: z.number().nullish() }).nullish() }).optional(),
});
const Comment = z.object({ value: z.string().nullish() }).nullish();
const Datasets = z.array(z.object({
  id: z.string(),
  type: z.string(),
  mountpoint: z.string().nullish(),
  comments: Comment,
  /* TrueNAS 25.10.3 returns the comment here, and leaves the other one empty. */
  user_properties: z.object({ comments: Comment }).nullish(),
}));
const Vm = z.object({
  id: z.number().int(),
  name: z.string(),
  description: z.string(),
  command_line_args: z.string(),
  status: z.object({ state: z.string() }),
});
const Jobs = z.array(z.object({ id: z.number(), state: z.string() }));

const STATES: Record<string, BoxState> = { RUNNING: 'running', STOPPED: 'stopped' };

/** JSON-RPC 2.0 over one WebSocket. The errors of TrueNAS name paths and arguments, so only their number is read. */
async function connect({ origin, dispatcher }: Server) {
  const socket = new WebSocket(`${origin.replace('https:', 'wss:')}${API}`, { ...(dispatcher && { dispatcher }) });
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: BoxError) => void }>();
  const lost = () => new BoxError('host_unreachable', 'Cannot reach the TrueNAS API over HTTPS. Check the address, and that TrueNAS is 25.10 or later.');
  let last = 0;

  const dropAll = () => {
    for (const { reject } of waiting.values()) reject(lost());
    waiting.clear();
  };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => socket.close(), 15_000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(lost()); });
    socket.addEventListener('close', () => { clearTimeout(timer); reject(lost()); dropAll(); });
  });
  socket.addEventListener('message', ({ data }) => {
    let reply;
    try {
      reply = Reply.safeParse(JSON.parse(String(data)));
    } catch {
      return socket.close();
    }
    /* Notifications carry no id. */
    if (!reply.success) return;
    const call = waiting.get(reply.data.id);
    waiting.delete(reply.data.id);
    if (!reply.data.error) return call?.resolve(reply.data.result);
    const isDenied = [EACCES, ENOTAUTHENTICATED].includes(reply.data.error.data?.error ?? 0);
    call?.reject(isDenied
      ? new BoxError('host_denied', 'TrueNAS does not let this API key manage virtual machines, datasets and files.')
      : new BoxError('engine_failed', 'TrueNAS refused the request. Check the host settings and the free memory and space of the NAS.'));
  });

  return {
    async call(method: string, ...params: unknown[]): Promise<unknown> {
      if (socket.readyState !== WebSocket.OPEN) throw lost();
      const id = ++last;
      const answer = new Promise<unknown>((resolve, reject) => waiting.set(id, { resolve, reject }));
      const timer = setTimeout(() => { waiting.get(id)?.reject(lost()); waiting.delete(id); }, CALL_WITHIN_MS);
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      return answer.finally(() => clearTimeout(timer));
    },
    async close() { socket.close(); },
    isLost: () => socket.readyState !== WebSocket.OPEN,
  };
}

/** TrueNAS 25.10, through https://api.truenas.com/v25.10/ */
export async function truenas(server: Server, settings: Record<string, string>, token: string): Promise<Management> {
  const parent = setting(settings, 'storage', DATASET, 'It is a dataset such as tank/boxes.');
  const image = setting(settings, 'image', IMAGE, 'It is the path of a qcow2, raw, vdi, vhdx or vmdk file below /mnt on the NAS.');
  const { call, close, isLost } = await connect(server);

  async function finish(job: unknown): Promise<void> {
    const id = z.number().int().parse(job);
    let state: string | undefined;
    await waitForJob(async () => {
      state = Jobs.parse(await call('core.get_jobs', [['id', '=', id]]))[0]?.state;
      return state !== 'WAITING' && state !== 'RUNNING';
    });
    if (state !== 'SUCCESS') throw new BoxError('engine_failed', 'A TrueNAS job failed. Open Jobs on the NAS for the reason.');
  }

  const datasets = async (filters: unknown[]) => Datasets.parse(await call('pool.dataset.query', filters));
  const datasetOf = (id: string) => `${parent}/${id}`;
  /* TrueNAS allows no hyphen in the name of a VM. */
  const nameOf = (id: string) => id.replace('-', '_');

  async function localAddress(): Promise<string> {
    const address = z.string().nullish().parse(await call('interface.websocket_local_ip'));
    if (!address || !guestIPv4(address)) throw new BoxError('engine_failed', 'Connect to TrueNAS through its own IPv4 address. The SSH port of the VM opens on that address.');
    return address;
  }

  async function freePort(): Promise<number> {
    const vms = z.array(Vm).parse(await call('vm.query'));
    const taken = new Set(vms.map((vm) => Number(FORWARD.exec(vm.command_line_args)?.[2])));
    for (;;) {
      const port = randomInt(20_000, 30_000);
      if (!taken.has(port)) return port;
    }
  }

  async function removeDataset(id: string): Promise<void> {
    const name = datasetOf(id);
    const children = await datasets([['id', '^', `${name}/`]]);
    if (children.some((child) => child.id !== `${name}/disk`)) conflict();
    await call('pool.dataset.delete', name, { recursive: true, force: false });
  }

  try {
    if (await call('auth.login_with_api_key', token) !== true) throw new BoxError('host_denied', 'TrueNAS refused the API key. It may be wrong, expired or revoked.');
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    isLost,

    async check() {
      const { supported } = z.object({ supported: z.boolean() }).parse(await call('vm.virtualization_details'));
      if (!supported) throw new BoxError('engine_failed', 'This TrueNAS cannot run virtual machines. Turn on virtualization in its firmware.');
      const [dataset] = await datasets([['id', '=', parent]]);
      if (dataset?.type !== 'FILESYSTEM' || !dataset.mountpoint?.startsWith('/mnt/')) throw new BoxError('engine_failed', `TrueNAS has no unlocked dataset ${parent}.`);
      const file = await call('filesystem.stat', image).catch((error: unknown) => {
        if (error instanceof BoxError && error.kind === 'engine_failed') return null;
        throw error;
      });
      if (z.object({ type: z.string() }).nullable().parse(file)?.type !== 'FILE') throw new BoxError('image_missing', 'TrueNAS has no cloud image at the path of this host.');
      await localAddress();
    },

    async create(id, userData) {
      const address = await localAddress();
      const dataset = datasetOf(id);
      const { mountpoint } = z.object({ mountpoint: z.string().startsWith('/mnt/') })
        .parse(await call('pool.dataset.create', { name: dataset, type: 'FILESYSTEM', comments: markerOf(id) }));
      const seed = `${mountpoint}/seed.iso`;

      const form = new FormData();
      form.set('data', JSON.stringify({ method: 'filesystem.put', params: [seed, { mode: 0o644 }] }));
      form.set('file', new Blob([Uint8Array.from(seedIso(id, userData))]), 'seed.iso');
      const upload = await request(server, '/_upload/', 'POST', { authorization: `Bearer ${token}` }, form);
      await finish(z.object({ job_id: z.number() }).parse(upload).job_id);

      /* TrueNAS reports no guest address. The network of QEMU itself gives the VM internet, and SSH a fixed port on the NAS.
       * Without an address of its own, this card takes the slot of the display, and the VM does not start. */
      const forward = `-netdev user,id=skydocked,hostfwd=tcp:${address}:${await freePort()}-:22 -device virtio-net-pci,netdev=skydocked,addr=0x1d`;
      const vm = Vm.parse(await call('vm.create', {
        name: nameOf(id),
        description: markerOf(id),
        vcpus: 1,
        cores: VCPUS,
        threads: 1,
        cpu_mode: 'HOST-PASSTHROUGH',
        memory: MEMORY_MIB,
        bootloader: 'UEFI',
        autostart: false,
        time: 'UTC',
        shutdown_timeout: 60,
        command_line_args: forward,
      }));
      await call('vm.device.create', { vm: vm.id, order: 1000, attributes: { dtype: 'DISK', type: 'VIRTIO', create_zvol: true, zvol_name: `${dataset}/disk`, zvol_volsize: DISK_BYTES } });
      await finish(await call('vm.import_disk_image', { diskimg: image, zvol: `${dataset}/disk` }));
      await call('vm.device.create', { vm: vm.id, order: 1001, attributes: { dtype: 'CDROM', path: seed } });
      await call('vm.start', vm.id, { overcommit: false });
    },

    async find(id) {
      const vms = z.array(Vm).parse(await call('vm.query', [['name', '=', nameOf(id)]]));
      const [dataset] = await datasets([['id', '=', datasetOf(id)]]);
      const [vm] = vms;
      if (vm && vm.description !== markerOf(id)) conflict();
      if (dataset && (dataset.comments?.value ?? dataset.user_properties?.comments?.value) !== markerOf(id)) conflict();
      if (!vm) return dataset && { ...unfinished, remove: () => removeDataset(id) };
      return {
        state: STATES[vm.status.state] ?? 'unhealthy',
        async start() {
          if (vm.status.state === 'SUSPENDED') await call('vm.resume', vm.id);
          else await call('vm.start', vm.id, { overcommit: false });
        },
        async stop(now) {
          if (now || vm.status.state === 'SUSPENDED') await call('vm.poweroff', vm.id);
          else await finish(await call('vm.stop', vm.id, { force: false, force_after_timeout: true }));
        },
        async remove() {
          await call('vm.delete', vm.id, { zvols: false, force: false });
          if (dataset) await removeDataset(id);
        },
        async guest() {
          const [, hostname, port] = FORWARD.exec(vm.command_line_args) ?? [];
          return hostname && port ? { hostname, port: Number(port) } : pending();
        },
      };
    },
  };
}
