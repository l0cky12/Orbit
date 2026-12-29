import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { serverVm } from '../src/boxes/server-vm.js';
import { unknownCertificate } from '../src/boxes/server-vm-tls.js';
import { BoxError } from '../src/boxes/types.js';
import { initializeTrustedCAs, setTrustedCAs } from '../src/trusted-ca.js';
import { makeHome } from './helpers.js';

const ID = 'orbit-0123abcd';
const USER_DATA = '#cloud-config\npackages: [docker.io]\n';
/** Every error answer of a fake carries this, so a message that repeats an answer is caught. */
const RAW_BODY = 'raw-provider-body /etc/secret';
const REFUSED = { status: 500, body: { message: RAW_BODY } };

type Answer = { status?: number; body?: unknown };
type Call = { method: string; path: string; query: URLSearchParams; headers: IncomingMessage['headers']; body: Record<string, unknown> };

const home = makeHome();
const servers: Server[] = [];
let requests = 0;
let tls: { key: string; cert: string };
let ca: string;

beforeAll(() => {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: home.path, stdio: 'ignore' });
  openssl('req', '-new', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '2', '-subj', '/CN=VM Test CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.pem');
  openssl('req', '-new', '-newkey', 'rsa:2048', '-noenc', '-subj', '/CN=vm', '-keyout', 'vm.key', '-out', 'vm.csr');
  writeFileSync(join(home.path, 'vm.ext'), 'subjectAltName=IP:127.0.0.1\n');
  openssl('x509', '-req', '-in', 'vm.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'vm.ext', '-out', 'vm.pem');
  const read = (name: string) => readFileSync(join(home.path, name), 'utf8');
  tls = { key: read('vm.key'), cert: read('vm.pem') };
  ca = read('ca.pem');
  initializeTrustedCAs(home.path, () => {});
  setTrustedCAs(home.path, [ca]);
});

const closeAll = () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
};
afterEach(closeAll);
afterAll(() => setTrustedCAs(home.path, []));

async function listen(answer: (call: Call) => Answer): Promise<{ server: Server; address: string }> {
  const server = createServer(tls, async (request, response) => {
    requests++;
    const url = new URL(request.url!, 'https://fake');
    const bytes = await buffer(request);
    const type = request.headers['content-type'] ?? '';
    let body: Record<string, unknown> = {};
    if (type.startsWith('multipart/')) {
      const form = await new Response(Uint8Array.from(bytes), { headers: { 'content-type': type } }).formData();
      for (const [name, value] of form) body[name] = typeof value === 'string' ? value : { name: value.name, text: await value.text() };
    } else if (bytes.length > 0) body = JSON.parse(bytes.toString());
    const { status = 200, body: out } = answer({ method: request.method!, path: url.pathname, query: url.searchParams, headers: request.headers, body });
    response.writeHead(status, { 'content-type': 'application/json' }).end(out === undefined ? '' : JSON.stringify(out));
  });
  server.on('upgrade', () => void requests++);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, address: `https://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Counts the calls that change something, and lets a test break one of them. */
class Changes {
  count = 0;
  breakAt = 0;
  isBroken = () => ++this.count === this.breakAt;
}

type Fake = {
  address: string;
  settings: Record<string, string>;
  token: string;
  changes: Changes;
  /** Everything on the server that this driver could have made. */
  leftovers(): unknown[];
  addForeign(name: string): void;
  foreign(): unknown;
  giveAddress(): void;
  guest: { hostname: string; port: number };
  seed(): string;
};

async function fakeProxmox(): Promise<Fake & { vms: Map<number, Record<string, unknown>>; isos: Map<string, string>; importing: number }> {
  const token = 'bot@pve!orbit=pve-secret';
  const vms = new Map<number, Record<string, unknown>>();
  const isos = new Map<string, string>();
  const changes = new Changes();
  let isReady = false;
  const fake = { importing: 0 };
  const upid = (kind: string) => ({ body: { data: `UPID:pve:1:2:3:${kind}:100:bot@pve!orbit:` } });
  const ok = (data: unknown) => ({ body: { data } });

  const { address } = await listen(({ method, path, query, headers, body }) => {
    if (headers.authorization !== `PVEAPIToken=${token}`) return { status: 401, body: { message: RAW_BODY } };
    const route = `${method} ${path.replace('/api2/json', '')}`;
    if (method !== 'GET' && changes.isBroken()) return REFUSED;
    const [, id, rest = ''] = /\/qemu\/(\d+)(\/.*)?$/.exec(path) ?? [];
    const vm = vms.get(Number(id));
    if (id && !vm) return REFUSED;
    if (vm && method === 'GET') {
      if (rest === '/config') return ok({ name: vm.name, description: `${vm.description}\n`, net0: 'virtio=BC:24:11:00:00:01,bridge=vmbr0' });
      if (rest === '/status/current') return ok({ status: vm.status, qmpstatus: vm.status, maxdisk: vm.maxdisk });
      if (rest === '/agent/network-get-interfaces') return isReady ? ok({ result: [
        { name: 'lo', 'hardware-address': '00:00:00:00:00:00', 'ip-addresses': [{ 'ip-address': '127.0.0.1' }] },
        { name: 'docker0', 'hardware-address': '02:42:00:00:00:01', 'ip-addresses': [{ 'ip-address': '172.17.0.1' }] },
        { name: 'ens18', 'hardware-address': 'bc:24:11:00:00:01', 'ip-addresses': [{ 'ip-address': 'fe80::1' }, { 'ip-address': '10.0.0.7' }] },
      ] }) : REFUSED;
    }
    if (vm && method === 'DELETE') return vm.status === 'stopped' ? (vms.delete(Number(id)), upid('qmdestroy')) : REFUSED;
    if (vm && rest === '/resize') return (vm.maxdisk = 32 * 1024 ** 3, upid('resize'));
    if (vm && rest.startsWith('/status/')) return (vm.status = rest === '/status/start' ? 'running' : 'stopped', upid('power'));
    if (route.startsWith('DELETE /nodes/pve/storage/local/content/')) return isos.delete(decodeURIComponent(path.split('/').at(-1)!)) ? upid('imgdel') : REFUSED;
    if (route.endsWith('/status')) return ok({ status: 'stopped', exitstatus: 'OK' });
    switch (route) {
      case 'GET /nodes': return ok([{ node: 'pve', status: 'online' }]);
      case 'GET /access/permissions': return ok({ [query.get('path')!]: Object.fromEntries([
        'VM.Allocate', 'VM.Audit', 'VM.Config.CDROM', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.HWType', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options',
        'VM.GuestAgent.Audit', 'VM.PowerMgmt', 'Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate',
      ].map((name) => [name, 1])) });
      case 'GET /nodes/pve/storage': return ok([{ storage: 'local', content: 'iso,import', active: 1 }, { storage: 'fast', content: 'images', active: 1 }]);
      case 'GET /nodes/pve/storage/local/content': return ok(query.get('content') === 'iso' ? [...isos.keys()].map((volid) => ({ volid })) : [{ volid: 'local:import/debian.qcow2' }]);
      case 'GET /nodes/pve/network': return ok([{ iface: 'vmbr0' }]);
      case 'GET /nodes/pve/qemu': return ok([...vms].map(([vmid, { name }]) => ({ vmid, name })));
      case 'GET /cluster/resources': return ok([...vms].map(([vmid, { name }]) => ({ vmid, name, node: 'pve', type: 'qemu' })));
      case 'GET /cluster/nextid': return ok(String(Math.max(99, ...vms.keys()) + 1));
      case 'GET /nodes/pve/tasks':
        if (fake.importing === 0) return ok([]);
        /* The VM turns up when its import ends. */
        if (--fake.importing === 0) vms.set(100, { name: ID, description: `Managed by Skydocked: ${ID}`, status: 'stopped' });
        return ok([{ user: 'bot@pve!orbit' }]);
      case 'POST /nodes/pve/storage/local/upload': {
        const { name, text } = body.filename as { name: string; text: string };
        isos.set(`local:iso/${name}`, text);
        return upid('imgcopy');
      }
      case 'POST /nodes/pve/qemu':
        vms.set(body.vmid as number, { ...body, status: 'stopped', maxdisk: 3 * 1024 ** 3 });
        return upid('qmcreate');
      default: return REFUSED;
    }
  });
  return Object.assign(fake, {
    address, token, changes, vms, isos,
    settings: { node: 'pve', image: 'local:import/debian.qcow2', storage: 'fast' },
    leftovers: () => [...isos.keys(), ...[...vms.values()].filter(({ description }) => description !== 'mine')],
    addForeign: (name: string) => void vms.set(200, { name, description: 'mine', status: 'running' }),
    foreign: () => structuredClone(vms.get(200)),
    giveAddress: () => void (isReady = true),
    guest: { hostname: '10.0.0.7', port: 22 },
    seed: () => [...isos.values()].join(),
  });
}

type NasVm = { id: number; name: string; description: string; command_line_args: string; status: { state: string } };

async function fakeTrueNas(): Promise<Fake & { vms: Map<number, NasVm>; datasets: Map<string, { type: string; comments: string }>; localIp: string }> {
  const token = '1-nas-secret';
  const vms = new Map<number, NasVm>();
  const datasets = new Map([['tank/boxes', { type: 'FILESYSTEM', comments: '' }]]);
  const files = new Map<string, string>();
  const changes = new Changes();
  const reads = /^(auth\.|core\.|filesystem\.stat|interface\.|vm\.query|vm\.virtualization|pool\.dataset\.query)/;
  let last = 0;
  const fake = { localIp: '10.0.0.5' };
  const guest = { hostname: '10.0.0.5', port: 0 };
  const matches = (value: string, [filter]: [[string, string, string]?]) => !filter || (filter[1] === '=' ? value === filter[2] : value.startsWith(filter[2]));

  const run = (method: string, [first, second]: any[]): unknown => {
    switch (method) {
      case 'core.get_jobs': return [{ id: first[0][2], state: 'SUCCESS' }];
      case 'filesystem.stat': return first === '/mnt/tank/debian.qcow2' ? { type: 'FILE' } : undefined;
      case 'interface.websocket_local_ip': return fake.localIp;
      case 'vm.virtualization_details': return { supported: true, error: null };
      case 'vm.query': return [...vms.values()].filter(({ name }) => matches(name, [first?.[0]]));
      case 'pool.dataset.query': return [...datasets].filter(([id]) => matches(id, first)).map(([id, { type, comments }]) => ({ id, type, mountpoint: `/mnt/${id}`, comments: { value: comments } }));
      case 'pool.dataset.create': return (datasets.set(first.name, { type: first.type, comments: first.comments }), { mountpoint: `/mnt/${first.name}` });
      case 'pool.dataset.delete':
        for (const name of datasets.keys()) if (name === first || name.startsWith(`${first}/`)) datasets.delete(name);
        for (const name of files.keys()) if (name.startsWith(`/mnt/${first}/`)) files.delete(name);
        return true;
      case 'vm.create': {
        if (/[^A-Za-z0-9_]/.test(first.name)) return undefined;
        const vm = { ...first, id: ++last, status: { state: 'STOPPED' } };
        guest.port = Number(/:(\d+)-:22/.exec(first.command_line_args)![1]);
        return (vms.set(last, vm), vm);
      }
      case 'vm.device.create':
        if (first.attributes.create_zvol) datasets.set(first.attributes.zvol_name, { type: 'VOLUME', comments: '' });
        return first.attributes.dtype === 'CDROM' && !files.has(first.attributes.path) ? undefined : { id: 1 };
      case 'vm.import_disk_image': return datasets.get(first.zvol)?.type === 'VOLUME' ? 7 : undefined;
      case 'vm.start': return (vms.get(first)!.status.state = 'RUNNING', null);
      case 'vm.stop': return second.force_after_timeout ? (vms.get(first)!.status.state = 'STOPPED', 8) : undefined;
      case 'vm.poweroff': return (vms.get(first)!.status.state = 'STOPPED', null);
      case 'vm.delete': return second.zvols ? undefined : vms.delete(first);
      default: return undefined;
    }
  };

  const { server, address } = await listen(({ path, headers, body }) => {
    if (path !== '/_upload/' || headers.authorization !== `Bearer ${token}`) return { status: 401, body: RAW_BODY };
    if (changes.isBroken()) return REFUSED;
    const { method, params } = JSON.parse(body.data as string);
    if (method !== 'filesystem.put') return REFUSED;
    files.set(params[0], (body.file as { text: string }).text);
    return { body: { job_id: 6 } };
  });
  new WebSocketServer({ server, path: '/api/v25.10.0' }).on('connection', (socket) => {
    let isSignedIn = false;
    socket.on('message', (data) => {
      const { id, method, params } = JSON.parse(String(data));
      const reply = (answer: object) => socket.send(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
      const refuse = (error: number) => reply({ error: { code: -32001, message: 'Method call error', data: { error, reason: RAW_BODY } } });
      if (method === 'auth.login_with_api_key') return reply({ result: (isSignedIn = params[0] === token) });
      if (!isSignedIn) return refuse(207);
      if (!reads.test(method) && changes.isBroken()) return refuse(14);
      const result = run(method, params);
      socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'collection_update', params: {} }));
      return result === undefined ? refuse(2) : reply({ result });
    });
  });
  return Object.assign(fake, {
    address, token, changes, vms, datasets, guest,
    settings: { storage: 'tank/boxes', image: '/mnt/tank/debian.qcow2' },
    leftovers: () => [...[...datasets.keys()].filter((name) => name !== 'tank/boxes' && name !== 'tank/boxes/other'), ...files.keys(), ...[...vms.values()].filter(({ description }) => description !== 'mine')],
    addForeign: (name: string) => void vms.set(900, { id: 900, name: name.replace('-', '_'), description: 'mine', command_line_args: '', status: { state: 'RUNNING' } }),
    foreign: () => structuredClone(vms.get(900)),
    giveAddress: () => {},
    seed: () => [...files.values()].join(),
  });
}

type VcVm = { name: string; power_state: string; disks: Record<string, { backing: { vmdk_file: string } }> };

async function fakeVCenter(): Promise<Fake & { vms: Map<string, VcVm>; tags: Map<string, { name: string; description: string; vms: string[] }>; cloning: number }> {
  const token = 'vc-secret';
  const disk = (file: string) => ({ backing: { vmdk_file: file } });
  const vms = new Map<string, VcVm>([['vm-1', { name: 'template', power_state: 'POWERED_OFF', disks: { 2000: disk('[ds] template/template.vmdk') } }]]);
  const tags = new Map<string, { name: string; description: string; vms: string[] }>();
  const categories = new Map([['cat-0', 'Backup']]);
  const changes = new Changes();
  let isReady = false;
  let seed = '';
  let last = 1;
  const sessions = new Set<string>();
  const fake = { cloning: 0 };
  const ok = (body?: unknown) => ({ body });
  const clone = (name: string) => {
    const id = `vm-${++last}`;
    vms.set(id, { name, power_state: 'POWERED_OFF', disks: { 2000: disk(`[ds] ${name}/${name}.vmdk`) } });
    return id;
  };

  const { address } = await listen(({ method, path, query, headers, body }) => {
    const route = `${method} ${path.replace('/api', '')}`;
    if (route === 'POST /session') {
      if (headers.authorization !== `Basic ${Buffer.from(`bot@vsphere.local:${token}`).toString('base64')}`) return { status: 401, body: { messages: [RAW_BODY] } };
      sessions.add('session-1');
      return { status: 201, body: 'session-1' };
    }
    if (!sessions.has(String(headers['vmware-api-session-id']))) return { status: 401, body: RAW_BODY };
    if (route === 'DELETE /session') return (sessions.clear(), ok());
    const action = query.get('action');
    if (method !== 'GET' && !action?.startsWith('list-') && changes.isBroken()) return REFUSED;
    const [, id = '', rest = ''] = /\/vcenter\/vm\/([^/]+)(\/.*)?$/.exec(path) ?? [];
    const vm = vms.get(id);
    if (id && !vm) return { status: 404, body: RAW_BODY };
    if (vm) {
      switch (`${method} ${rest}`) {
        case 'GET ': return ok({ power_state: vm.power_state, disks: vm.disks });
        case 'DELETE ': {
          if (vm.power_state !== 'POWERED_OFF') return REFUSED;
          vms.delete(id);
          for (const tag of tags.values()) tag.vms = tag.vms.filter((entry) => entry !== id);
          return ok();
        }
        case 'PATCH /hardware/cpu': return body.count === 2 ? ok() : REFUSED;
        case 'PATCH /hardware/memory': return body.size_MiB === 4096 ? ok() : REFUSED;
        case 'PUT /guest/customization': return ((seed = JSON.stringify(body)), ok());
        case 'POST /power': return ((vm.power_state = action === 'start' ? 'POWERED_ON' : 'POWERED_OFF'), ok());
        case 'POST /guest/power': return ((vm.power_state = 'POWERED_OFF'), ok());
        case 'GET /guest/networking/interfaces': return isReady ? ok([
          { ip: { ip_addresses: [{ ip_address: '172.17.0.1' }] } },
          { nic: '4000', ip: { ip_addresses: [{ ip_address: 'fe80::1' }, { ip_address: '10.0.0.9' }] } },
        ]) : { status: 503, body: RAW_BODY };
      }
      if (method === 'DELETE' && rest.startsWith('/hardware/disk/')) return (delete vm.disks[rest.split('/').at(-1)!], ok());
      return REFUSED;
    }
    const [, tagId = ''] = /\/tagging\/tag(?:-association)?\/([^/]+)$/.exec(path) ?? [];
    const tag = tags.get(decodeURIComponent(tagId));
    if (tag) {
      if (method === 'GET') return ok({ id: tagId, ...tag });
      if (method === 'PATCH') return ((tag.description = body.description as string), ok());
      if (method === 'DELETE') return (tags.delete(tagId), ok());
      if (action === 'attach') return (tag.vms.push((body.object_id as { id: string }).id), ok());
      if (action === 'list-attached-objects') return ok(tag.vms.map((entry) => ({ id: entry, type: 'VirtualMachine' })));
    }
    if (route.startsWith('GET /cis/tagging/category/')) return ok({ id: path.split('/').at(-1), name: categories.get(path.split('/').at(-1)!) });
    if (route.startsWith('GET /cis/tasks/')) {
      if (fake.cloning === 0) return ok({ status: 'SUCCEEDED', result: `vm-${last}` });
      if (--fake.cloning === 0) clone(ID);
      return ok({ status: 'RUNNING' });
    }
    switch (route) {
      case 'GET /vcenter/vm': {
        const wanted = (key: string, entry: VcVm) => (query.has('names') ? entry.name === query.get('names') : key === query.get('vms'));
        return ok([...vms].filter(([key, entry]) => wanted(key, entry)).map(([key, { name, power_state }]) => ({ vm: key, name, power_state })));
      }
      case 'POST /vcenter/vm':
        if (body.source !== 'vm-1' || body.power_on !== false || query.get('vmw-task') !== 'true') return REFUSED;
        clone(body.name as string);
        return { status: 202, body: 'task-1' };
      case 'GET /cis/tagging/category': return ok([...categories.keys()]);
      case 'POST /cis/tagging/category': return (categories.set('cat-1', body.name as string), ok('cat-1'));
      case 'POST /cis/tagging/tag':
        if (action === 'list-tags-for-category') return ok(body.category_id === 'cat-1' ? [...tags.keys()] : []);
        tags.set('tag-1', { name: body.name as string, description: body.description as string, vms: [] });
        return ok('tag-1');
      default: return REFUSED;
    }
  });
  return Object.assign(fake, {
    address, token, changes, vms, tags,
    settings: { user: 'bot@vsphere.local', template: 'vm-1' },
    leftovers: () => [...tags.values(), ...[...vms].filter(([key]) => key !== 'vm-1' && key !== 'vm-900')],
    addForeign: (name: string) => void vms.set('vm-900', { name, power_state: 'POWERED_ON', disks: {} }),
    foreign: () => structuredClone(vms.get('vm-900')),
    giveAddress: () => void (isReady = true),
    guest: { hostname: '10.0.0.9', port: 22 },
    seed: () => seed,
  });
}

const fakes = { pve: fakeProxmox, nas: fakeTrueNas, vs: fakeVCenter };
type Platform = keyof typeof fakes;
const connect = (platform: Platform, { address, settings, token }: Pick<Fake, 'address' | 'settings' | 'token'>) => serverVm({ platform, address, settings }, token);

async function refusal(work: Promise<unknown>, { token }: { token: string }): Promise<BoxError> {
  const error = await work.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(BoxError);
  const { message } = error as BoxError;
  for (const secret of [RAW_BODY, token, token.split('=').at(-1)!]) expect(message).not.toContain(secret);
  return error as BoxError;
}

describe.each(['pve', 'nas', 'vs'] as const)('a VM on %s', (platform) => {
  it('is created, stopped, started and destroyed, and the other VMs stay', async () => {
    const fake = await fakes[platform]();
    const vm = connect(platform, fake);
    fake.addForeign('other');
    const other = fake.foreign();
    await vm.check();
    expect(fake.changes.count).toBe(0);
    expect(await vm.status(ID)).toBe('missing');
    expect((await refusal(vm.start(ID), fake)).kind).toBe('missing');

    await vm.create(ID, USER_DATA);
    expect(await vm.status(ID)).toBe('running');
    expect(fake.seed()).toContain('docker.io');
    if (platform !== 'nas') expect((await refusal(vm.guest(ID), fake)).kind).toBe('not_running');
    fake.giveAddress();
    expect(await vm.guest(ID)).toEqual(fake.guest);

    await vm.stop(ID);
    await vm.stop(ID);
    expect(await vm.status(ID)).toBe('stopped');
    expect((await refusal(vm.guest(ID), fake)).kind).toBe('not_running');
    await vm.start(ID);
    await vm.start(ID);
    expect(await vm.status(ID)).toBe('running');

    await vm.destroy(ID);
    await vm.destroy(ID);
    expect(await vm.status(ID)).toBe('missing');
    expect(fake.leftovers()).toEqual([]);
    expect(fake.foreign()).toEqual(other);
  });

  it('is not created twice', async () => {
    const fake = await fakes[platform]();
    const vm = connect(platform, fake);
    await vm.create(ID, USER_DATA);
    expect((await refusal(vm.create(ID, USER_DATA), fake)).kind).toBe('exists');
    expect(await vm.status(ID)).toBe('running');
  });

  it('never touches a VM of the same name that somebody else made', async () => {
    const fake = await fakes[platform]();
    const vm = connect(platform, fake);
    fake.addForeign(ID);
    const other = fake.foreign();
    for (const act of ['create', 'status', 'start', 'stop', 'guest', 'destroy'] as const) {
      expect((await refusal(vm[act](ID, USER_DATA), fake)).kind).toBe('exists');
    }
    expect(fake.foreign()).toEqual(other);
    expect(fake.changes.count).toBe(0);
  });

  it('can be destroyed after a create that broke at any step', async () => {
    const whole = await fakes[platform]();
    await connect(platform, whole).create(ID, USER_DATA);
    const steps = whole.changes.count;
    expect(steps).toBeGreaterThan(3);
    for (let step = 1; step <= steps; step++) {
      const fake = await fakes[platform]();
      fake.addForeign('other');
      const vm = connect(platform, fake);
      fake.changes.breakAt = step;
      expect((await refusal(vm.create(ID, USER_DATA), fake)).kind).toBe('engine_failed');
      await vm.destroy(ID);
      expect(fake.leftovers(), `after step ${step}`).toEqual([]);
      expect(await vm.status(ID)).toBe('missing');
      expect(fake.foreign()).toBeDefined();
    }
  });

  it('reports wrong credentials', async () => {
    const fake = await fakes[platform]();
    const token = platform === 'pve' ? 'bot@pve!orbit=wrong-secret' : 'wrong-secret';
    expect((await refusal(connect(platform, { ...fake, token }).check(), { token })).kind).toBe('host_denied');
    expect((await refusal(connect(platform, { ...fake, token: '' }).check(), fake)).kind).toBe('host_denied');
  });

  it('sends no secret to a server with an unknown certificate, and accepts exactly the one that the user trusted', async () => {
    const fake = await fakes[platform]();
    setTrustedCAs(home.path, []);
    try {
      const fingerprint = await unknownCertificate(fake.address);
      expect(fingerprint).toMatch(/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      const seen = requests;
      expect((await refusal(connect(platform, fake).check(), fake)).kind).toBe('host_denied');
      const other = 'AA:'.repeat(31) + 'AA';
      expect(await refusal(connect(platform, { ...fake, settings: { ...fake.settings, certificate: other } }).check(), fake)).toMatchObject({ kind: 'host_denied', message: expect.stringContaining('another certificate') as string });
      expect(requests).toBe(seen);
      /* The certificate names another address than this one, as it does on many home servers. */
      const settings = { ...fake.settings, certificate: fingerprint ?? '' };
      const vm = connect(platform, { ...fake, address: fake.address.replace('127.0.0.1', 'localhost'), settings });
      await vm.check();
      await vm.create(ID, USER_DATA);
      expect(await vm.status(ID)).toBe('running');
    } finally {
      setTrustedCAs(home.path, [ca]);
    }
    expect(await unknownCertificate(fake.address)).toBeNull();
  });

  it('refuses unsafe addresses, ids and settings before it sends anything', async () => {
    const fake = await fakes[platform]();
    for (const address of [fake.address.replace('https', 'http'), `${fake.address}/path`, 'nonsense']) {
      await refusal(connect(platform, { ...fake, address }).check(), fake);
    }
    for (const id of ['orbit-../1', 'other', 'orbit-']) expect((await refusal(connect(platform, fake).destroy(id), fake)).kind).toBe('host_denied');
    for (const name of Object.keys(fake.settings)) {
      const settings = { ...fake.settings, [name]: '../x,import-from=/etc/shadow\n:' };
      await refusal(connect(platform, { ...fake, settings }).create(ID, USER_DATA), fake);
    }
    expect(fake.changes.count).toBe(0);
  });
});

describe('Proxmox VE', () => {
  it('waits for an import that outlived its caller, then removes the VM', async () => {
    const fake = await fakeProxmox();
    const vm = connect('pve', fake);
    fake.isos.set(`local:iso/skydocked-${ID}.iso`, '');
    fake.importing = 2;
    expect(await vm.status(ID)).toBe('unhealthy');
    await vm.destroy(ID);
    expect(fake.leftovers()).toEqual([]);
  });
});

describe('TrueNAS', () => {
  it('keeps a dataset that holds more than the disk of the VM', async () => {
    const fake = await fakeTrueNas();
    const vm = connect('nas', fake);
    await vm.create(ID, USER_DATA);
    fake.datasets.set(`tank/boxes/${ID}/photos`, { type: 'FILESYSTEM', comments: '' });
    expect((await refusal(vm.destroy(ID), fake)).kind).toBe('exists');
    expect(fake.datasets.has(`tank/boxes/${ID}/photos`)).toBe(true);
  });

  it('needs an IPv4 management address for the SSH port', async () => {
    const fake = await fakeTrueNas();
    fake.localIp = 'fd00::5';
    expect((await refusal(connect('nas', fake).check(), fake)).kind).toBe('engine_failed');
  });
});

describe('vCenter', () => {
  it('waits for a clone that outlived its caller, then removes the VM', async () => {
    const fake = await fakeVCenter();
    const vm = connect('vs', fake);
    fake.changes.breakAt = 3;
    await refusal(vm.create(ID, USER_DATA), fake);
    expect([...fake.tags.values()]).toMatchObject([{ name: ID, vms: [] }]);
    fake.tags.get('tag-1')!.description += '\ntask-1';
    fake.cloning = 2;
    await vm.destroy(ID);
    expect(fake.leftovers()).toEqual([]);
  });

  it('detaches a disk from another folder before it deletes the VM', async () => {
    const fake = await fakeVCenter();
    const vm = connect('vs', fake);
    await vm.create(ID, USER_DATA);
    const [, clone] = [...fake.vms.values()];
    clone!.disks[2001] = { backing: { vmdk_file: '[ds] archive/photos.vmdk' } };
    await vm.destroy(ID);
    expect(clone!.disks).toEqual({ 2000: { backing: { vmdk_file: `[ds] ${ID}/${ID}.vmdk` } } });
  });
});
