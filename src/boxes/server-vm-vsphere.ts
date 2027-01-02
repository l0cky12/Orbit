import { z } from 'zod';
import { conflict, guestIPv4, markerOf, MEMORY_MIB, pending, request, setting, unfinished, VCPUS, waitForJob, type Management } from './server-vm-api.js';
import type { Server } from './server-vm-tls.js';
import { BoxError, type BoxState } from './types.js';

const ID = /^[A-Za-z0-9:_-]+$/;
const CATEGORY = 'Skydocked';
const SHUTDOWN_WITHIN_MS = 60_000;
const CLONE_WITHIN_MS = 60 * 60_000;
/* Stands in the tag where the task goes, until vCenter names the task. */
const ASKED = 'asked ';

const Id = z.string().regex(ID);
const Ids = z.array(z.string());
const Vms = z.array(z.object({ vm: Id, name: z.string(), power_state: z.string() }));
const Vm = z.object({
  power_state: z.string(),
  disks: z.record(z.string().regex(ID), z.object({ backing: z.object({ vmdk_file: z.string().optional() }) })),
});
const Category = z.object({ id: z.string(), name: z.string() });
const Tag = z.object({ id: z.string(), name: z.string(), description: z.string() });
const Task = z.object({ status: z.string(), result: z.unknown().optional() });
const Interfaces = z.array(z.object({
  nic: z.string().nullish(),
  ip: z.object({ ip_addresses: z.array(z.object({ ip_address: z.string() })) }).nullish(),
}));

const STATES: Record<string, BoxState> = { POWERED_ON: 'running', POWERED_OFF: 'stopped' };
/** `[datastore] folder/disk.vmdk` without the file name. */
const folderOf = (file: string | undefined) => file?.slice(0, file.lastIndexOf('/'));

/** vCenter 7.0 Update 3 and later, through https://developer.broadcom.com/xapis/vsphere-automation-api/ */
export async function vsphere(server: Server, settings: Record<string, string>, token: string): Promise<Management> {
  const user = setting(settings, 'user', /^[^\x00-\x1f:]+$/, 'It is a vCenter user such as user@vsphere.local.');
  const template = setting(settings, 'template', ID, 'It is the id of a powered-off VM, such as vm-123.');
  const basic = Buffer.from(`${user}:${token}`).toString('base64');
  const session = z.string().min(1).parse(await request(server, '/api/session', 'POST', { authorization: `Basic ${basic}` }));

  const call = (method: string, path: string, body?: object) => request(server, `/api${path}`, method, { 'vmware-api-session-id': session }, body);
  const machineOf = (vm: string) => `/vcenter/vm/${vm}`;
  const read = async (vm: string) => Vm.parse(await call('GET', machineOf(vm)));
  const encoded = encodeURIComponent;

  async function category(): Promise<string | undefined> {
    for (const id of Ids.parse(await call('GET', '/cis/tagging/category'))) {
      const { name } = Category.parse(await call('GET', `/cis/tagging/category/${encoded(id)}`));
      if (name === CATEGORY) return id;
    }
    return undefined;
  }

  /** One tag for each VM carries the ownership marker, because this API can neither read nor write the notes of a VM. */
  async function tagOf(id: string): Promise<{ tag: string; task: string | undefined } | undefined> {
    const parent = await category();
    if (parent === undefined) return undefined;
    for (const tag of Ids.parse(await call('POST', '/cis/tagging/tag?action=list-tags-for-category', { category_id: parent }))) {
      const { name, description } = Tag.parse(await call('GET', `/cis/tagging/tag/${encoded(tag)}`));
      if (name !== id) continue;
      const [marker, task] = description.split('\n');
      return marker === markerOf(id) ? { tag, task } : conflict();
    }
    return undefined;
  }

  const named = async (id: string) => Vms.parse(await call('GET', `/vcenter/vm?names=${encoded(id)}`)).filter(({ name }) => name === id);
  const attachedTo = async (tag: string) =>
    z.array(z.object({ id: z.string(), type: z.string() })).parse(await call('POST', `/cis/tagging/tag-association/${encoded(tag)}?action=list-attached-objects`));

  async function finish(task: string): Promise<z.infer<typeof Task> | undefined> {
    let result: z.infer<typeof Task> | undefined;
    await waitForJob(async () => {
      result = Task.parse(await call('GET', `/cis/tasks/${encoded(task)}`));
      return result.status === 'SUCCEEDED' || result.status === 'FAILED';
    });
    return result;
  }

  async function clone(id: string, tag: string): Promise<string> {
    const note = (text: string) => call('PATCH', `/cis/tagging/tag/${encoded(tag)}`, { description: `${markerOf(id)}\n${text}` });
    /* vCenter lists the VM only when the clone is done, so an early deletion has to know what to wait for. The answer with the task can get lost. */
    await note(`${ASKED}${Date.now()}`);
    const answer = await call('POST', '/vcenter/vm?action=clone&vmw-task=true', { source: template, name: id, power_on: false }).catch(async (error: unknown) => {
      if (error instanceof BoxError && error.kind !== 'host_unreachable') await note('');
      throw error;
    });
    const task = z.string().parse(answer);
    await note(task);
    const result = await finish(task);
    if (result?.status !== 'SUCCEEDED') throw new BoxError('engine_failed', 'vCenter could not clone the template. Open its recent tasks for the reason.');
    return Id.parse(result.result);
  }

  async function powerOff(vm: string, now: boolean): Promise<void> {
    if (!now) {
      const asked = await call('POST', `${machineOf(vm)}/guest/power?action=shutdown`).then(() => true, () => false);
      const deadline = Date.now() + SHUTDOWN_WITHIN_MS;
      if (asked) await waitForJob(async () => (await read(vm)).power_state === 'POWERED_OFF' || Date.now() > deadline);
    }
    if ((await read(vm)).power_state !== 'POWERED_OFF') await call('POST', `${machineOf(vm)}/power?action=stop`);
  }

  /** Deleting a VM also deletes its disks, so a disk that somebody attached from another folder is detached first. */
  async function detachForeignDisks(vm: string): Promise<void> {
    const disks = Object.entries((await read(vm)).disks);
    const [first] = disks.map(([key]) => Number(key)).sort((a, b) => a - b);
    const home = folderOf(disks.find(([key]) => Number(key) === first)?.[1].backing.vmdk_file);
    for (const [key, { backing }] of disks) {
      if (folderOf(backing.vmdk_file) !== home) await call('DELETE', `${machineOf(vm)}/hardware/disk/${key}`);
    }
  }

  const api: Management = {
    close: async () => { await call('DELETE', '/session').catch(() => {}); },

    async check() {
      const vms = Vms.parse(await call('GET', `/vcenter/vm?vms=${encoded(template)}`));
      const source = vms.find(({ vm }) => vm === template);
      if (!source) throw new BoxError('image_missing', `vCenter shows this user no VM with the id ${template}.`);
      if (source.power_state !== 'POWERED_OFF') throw new BoxError('image_missing', `Shut the VM ${template} down. Skydocked clones it only while it is off.`);
      await category();
    },

    async create(id, userData) {
      const parent = await category() ?? z.string().parse(await call('POST', '/cis/tagging/category', {
        name: CATEGORY, description: 'Marks the virtual machines that Skydocked manages', cardinality: 'MULTIPLE', associable_types: ['VirtualMachine'],
      }));
      const tag = z.string().parse(await call('POST', '/cis/tagging/tag', { category_id: parent, name: id, description: markerOf(id) }));
      const vm = await clone(id, tag);
      await call('POST', `/cis/tagging/tag-association/${encoded(tag)}?action=attach`, { object_id: { id: vm, type: 'VirtualMachine' } });
      await call('PATCH', `${machineOf(vm)}/hardware/cpu`, { count: VCPUS });
      await call('PATCH', `${machineOf(vm)}/hardware/memory`, { size_MiB: MEMORY_MIB });
      await call('PUT', `${machineOf(vm)}/guest/customization`, {
        spec: {
          configuration_spec: {
            cloud_config: { type: 'CLOUDINIT', cloudinit: { metadata: JSON.stringify({ 'instance-id': id, 'local-hostname': id }), userdata: userData } },
          },
          global_DNS_settings: {},
          interfaces: [],
        },
      });
      await call('POST', `${machineOf(vm)}/power?action=start`);
    },

    async find(id) {
      const [vm, ...others] = await named(id);
      const owned = await tagOf(id);
      if (!vm && !owned) return undefined;
      if (!owned || others.length > 0) conflict();
      const { tag, task } = owned;
      const removeTag = async () => { await call('DELETE', `/cis/tagging/tag/${encoded(tag)}`); };
      const tagged = await attachedTo(tag);
      if (!vm) {
        /* Somebody renamed the VM, so it has to stay. */
        if (tagged.length > 0) conflict();
        return {
          ...unfinished,
          async remove() {
            /* vCenter forgets old tasks. Their clone is done, or it never was. */
            if (task?.startsWith(ASKED)) {
              if (Date.now() - Number(task.slice(ASKED.length)) < CLONE_WITHIN_MS && (await named(id)).length === 0) throw new BoxError('in_use', 'vCenter may still be copying this VM, because the connection broke while Skydocked asked for it. Delete this computer again in an hour.');
            } else if (task) await finish(task).catch((error: unknown) => { if (!(error instanceof BoxError) || error.kind !== 'engine_failed') throw error; });
            const late = (await named(id)).length > 0 ? await api.find(id) : undefined;
            await (late ? late.remove() : removeTag());
          },
        };
      }
      /* The tag exists before the clone and goes on it before its first start, so a clone without the tag is still off. */
      const isUnfinished = tagged.length === 0 && vm.power_state === 'POWERED_OFF';
      if (!isUnfinished && !tagged.some((entry) => entry.type === 'VirtualMachine' && entry.id === vm.vm)) conflict();
      return {
        state: isUnfinished ? 'unhealthy' : STATES[vm.power_state] ?? 'unhealthy',
        async start() {
          if (isUnfinished) await unfinished.start();
          await call('POST', `${machineOf(vm.vm)}/power?action=start`);
        },
        stop: (now) => powerOff(vm.vm, now),
        async remove() {
          await detachForeignDisks(vm.vm);
          await call('DELETE', machineOf(vm.vm));
          await removeTag();
        },
        async guest() {
          const answer = await call('GET', `${machineOf(vm.vm)}/guest/networking/interfaces`).catch((error: unknown) => {
            /* vCenter answers 503 until VMware Tools run. */
            if (error instanceof BoxError && error.kind === 'engine_failed') pending();
            throw error;
          });
          /* An interface without a virtual adapter is a bridge inside the guest, such as the one of Docker. */
          const addresses = Interfaces.parse(answer).filter(({ nic }) => nic).flatMap(({ ip }) => ip?.ip_addresses ?? []);
          const hostname = addresses.map((entry) => entry.ip_address).find(guestIPv4);
          return hostname === undefined ? pending() : { hostname, port: 22 };
        },
      };
    },
  };
  return api;
}
