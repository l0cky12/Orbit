import { BoxError, type BoxState } from './types.js';
import { conflict, pending, type Management } from './server-vm-api.js';
import { proxmox } from './server-vm-proxmox.js';
import { truenas } from './server-vm-truenas.js';
import { vsphere } from './server-vm-vsphere.js';

type Host = { platform: 'pve' | 'nas' | 'vs'; address: string; settings: Record<string, string> };

export function serverVm({ platform, address, settings }: Host, token: string) {
  async function run<T>(id: string | null, task: (api: Management) => Promise<T>): Promise<T> {
    try {
      const url = new URL(address);
      if (url.protocol !== 'https:' || url.href !== url.origin + '/') {
        throw new BoxError('host_denied', 'Enter the HTTPS root of the VM server.');
      }
      if (!token || (id !== null && !/^orbit-[a-f0-9]+$/.test(id))) {
        throw new BoxError('host_denied', 'Missing VM credentials or invalid box ID.');
      }
      const api: Management = await ({ pve: proxmox, nas: truenas, vs: vsphere })[platform](url.origin, settings, token);
      try {
        return await task(api);
      } finally {
        await api.close?.();
      }
    } catch (error) {
      if (error instanceof BoxError) throw error;
      throw new BoxError('engine_failed', 'Unexpected VM server response or invalid host settings.');
    }
  }

  return {
    check: () => run(null, api => api.check()),
    create: (id: string, userData: string) => run(id, async api => {
      if (await api.find(id)) conflict();
      await api.create(id, userData);
    }),
    status: (id: string) => run<BoxState | 'missing'>(id, async api => (await api.find(id))?.state ?? 'missing'),
    start: (id: string) => run(id, async api => {
      const vm = await api.find(id);
      if (!vm) throw new BoxError('missing', 'This VM no longer exists.');
      if (vm.state !== 'running' && vm.state !== 'starting') await vm.start();
    }),
    stop: (id: string) => run(id, async api => {
      const vm = await api.find(id);
      if (vm && vm.state !== 'stopped') await vm.stop(false);
    }),
    destroy: (id: string) => run(id, async api => {
      const vm = await api.find(id);
      if (!vm) return;
      if (vm.state !== 'stopped') await vm.stop(true);
      await vm.remove();
    }),
    guest: (id: string) => run(id, async api => {
      const vm = await api.find(id);
      if (!vm || vm.state !== 'running') pending();
      return vm.guest();
    }),
  };
}
