import { expect, test } from 'vitest';
import { DaemonError } from '../src/api/client';
import { createAlerts, type Phone } from '../src/notifications/alerts';
import type { Device, Message, NotificationsApi, Registration } from '../src/notifications/api';
import { isTime, newWebhook, topicOf } from '../src/notifications/settings';
import { memoryVault } from './helpers';

const link = { url: 'http://100.64.0.1:7718', token: 'secret' };
const message = (body: string): Message => ({ title: 'Skydocked', body, link: 'orbit://chat/a', sessionId: 'a', collapseId: body });

function setup({ allowed = true, token = null as string | null } = {}) {
  const devices = new Map<string, Device>();
  const registered: Registration[] = [];
  let waiting: { entry: string; message: Message }[] = [];
  const shown: string[] = [];
  const watching = { current: false };
  const computer = { answers: true };
  const missing = () => new DaemonError('rejected', 'there is no such device', 404);
  const api: NotificationsApi = {
    devices: async () => [...devices.values()],
    async register(id, registration) {
      registered.push(registration);
      const { webhook, mutedBots, quietHours, showPreview, apnsToken } = registration;
      const device: Device = { id, webhook, mutedBots, quietHours, showPreview, channel: apnsToken ? 'apns' : webhook ? 'webhook' : 'local' };
      devices.set(id, device);
      return device;
    },
    async remove(id) {
      if (!computer.answers) throw new DaemonError('unreachable', 'Cannot reach Skydocked.');
      if (!devices.delete(id)) throw missing();
    },
    test: async () => 'local',
    async collect(id, confirmed) {
      if (!devices.has(id)) throw missing();
      waiting = waiting.filter(({ entry }) => !confirmed.includes(entry));
      return waiting;
    },
    bots: async () => [],
    bot: async () => Promise.reject(missing()),
    card: async () => Promise.reject(missing()),
  };
  const phone: Phone = {
    allow: async () => allowed,
    pushToken: async () => token,
    async show({ body }) {
      if (body === 'broken') throw new Error('iOS refused it');
      shown.push(body);
    },
    watch: async () => void (watching.current = true),
    unwatch: async () => void (watching.current = false),
  };
  const vault = memoryVault();
  const alerts = createAlerts({ vault, phone, api: () => api, newId: () => 'phone-1' });
  return { alerts, phone, api, computer, devices, registered, shown, watching, vault, setWaiting: (next: typeof waiting) => (waiting = next) };
}

test('registers without a push token on a free account, and collects in the background', async () => {
  const { alerts, registered, watching } = setup();
  expect(await alerts.turnOn(link)).toMatchObject({ id: 'phone-1', channel: 'local' });
  expect(registered).toMatchObject([{ apnsToken: null, showPreview: false }]);
  expect(watching.current).toBe(true);
});

test('reopening settings retries local background registration and reports persistent failure', async () => {
  const { alerts, phone, api, vault, devices, watching } = setup();
  const watch = phone.watch;
  phone.watch = async () => { throw new Error('scheduling unavailable'); };
  expect(await alerts.turnOn(link)).toMatchObject({ id: 'phone-1', backgroundUnavailable: true });
  const reopened = createAlerts({ vault, phone, api: () => api, newId: () => 'other' });
  expect(await reopened.refresh(link)).toMatchObject({ id: 'phone-1', backgroundUnavailable: true });
  phone.watch = watch;
  expect(await reopened.refresh(link)).toMatchObject({ id: 'phone-1', channel: 'local', backgroundUnavailable: false });
  expect(watching.current).toBe(true);
  expect(devices.size).toBe(1);
});

test('registers nothing when the user does not allow notifications', async () => {
  const { alerts, registered, vault } = setup({ allowed: false });
  expect(await alerts.turnOn(link)).toBeNull();
  expect(registered).toEqual([]);
  expect(vault.saved).toEqual({});
});

test('sends the push token with every change, and keeps the other settings', async () => {
  const { alerts, registered } = setup({ token: 'abcd' });
  await alerts.turnOn(link);
  await alerts.change({ mutedBots: ['loud'] });
  await alerts.change({ showPreview: true });
  expect(registered.at(-1)).toMatchObject({ apnsToken: 'abcd', mutedBots: ['loud'], showPreview: true });
});

test('shows each waiting message once, also when the timer and the background task run together', async () => {
  const { alerts, shown, setWaiting } = setup();
  await alerts.turnOn(link);
  setWaiting([{ entry: '1', message: message('one') }, { entry: '2', message: message('two') }]);
  expect(await Promise.all([alerts.collect(), alerts.collect()])).toEqual([2, 0]);
  expect(shown).toEqual(['one', 'two']);
});

test('does not show a message again when a later one fails', async () => {
  const { alerts, shown, setWaiting } = setup();
  await alerts.turnOn(link);
  setWaiting([{ entry: '1', message: message('one') }, { entry: '2', message: message('broken') }]);
  await expect(alerts.collect()).rejects.toThrow('iOS refused it');
  setWaiting([{ entry: '1', message: message('one') }, { entry: '3', message: message('three') }]);
  await alerts.collect();
  expect(shown).toEqual(['one', 'three']);
});

test('stays on when the computer cannot be told to stop, and goes off when it can', async () => {
  const { alerts, computer, devices, vault, watching } = setup();
  await alerts.turnOn(link);
  computer.answers = false;
  await expect(alerts.turnOff()).rejects.toThrow('Cannot reach Skydocked');
  expect(watching.current).toBe(true);
  computer.answers = true;
  await alerts.turnOff();
  expect([vault.saved, devices.size, watching.current]).toEqual([{}, 0, false]);
  expect(await alerts.refresh(link)).toBeNull();
  expect(await alerts.collect()).toBe(0);
});

test('goes off when the computer already forgot the phone', async () => {
  const { alerts, devices, vault } = setup();
  await alerts.turnOn(link);
  devices.clear();
  await alerts.turnOff();
  expect(vault.saved).toEqual({});
});

test('disconnecting deletes the copy of the token, even when the computer does not answer', async () => {
  const { alerts, computer, vault, watching } = setup();
  await alerts.turnOn(link);
  computer.answers = false;
  await alerts.disconnect();
  expect([vault.saved, watching.current]).toEqual([{}, false]);
});

test('moves to another computer, and tells the old one to stop', async () => {
  const removedFrom: string[] = [];
  const base = setup();
  const vault = memoryVault();
  const known = new Map<string, Device[]>();
  const phone: Phone = { allow: async () => true, pushToken: async () => null, show: async () => {}, watch: async () => {}, unwatch: async () => {} };
  const settings = { webhook: null, mutedBots: [], quietHours: null, showPreview: false };
  const alerts = createAlerts({
    vault,
    phone,
    newId: () => 'phone-1',
    api: ({ url }) => ({
      ...base.api,
      devices: async () => known.get(url) ?? [],
      async register(id) {
        const device: Device = { ...settings, id, channel: 'local' };
        known.set(url, [device]);
        return device;
      },
      remove: async () => void removedFrom.push(url),
    }),
  });
  await alerts.turnOn(link);
  await alerts.refresh({ url: 'https://other.ts.net', token: 'other' });
  expect(removedFrom).toEqual([link.url]);
  known.set('http://renamed:7718', known.get('https://other.ts.net') ?? []);
  await alerts.refresh({ url: 'http://renamed:7718', token: 'other' });
  expect(removedFrom).toEqual([link.url]);
});

test('makes a long random topic, and refuses a server that is not https', () => {
  const zeros = (count: number) => new Uint8Array(count);
  const webhook = newWebhook(' https://ntfy.example.com/base/ ', zeros);
  expect(webhook).toBe(`https://ntfy.example.com/base/skydocked-${'0'.repeat(32)}`);
  expect(topicOf(webhook ?? '')).toBe(`skydocked-${'0'.repeat(32)}`);
  for (const server of ['', 'ntfy.sh', 'http://ntfy.sh', 'https://', 'https://me:pw@ntfy.sh', 'https://ntfy.sh/?a']) expect(newWebhook(server, zeros)).toBeNull();
  expect(['00:00', '23:59', '7:00', '24:00', ''].map(isTime)).toEqual([true, true, false, false, false]);
});

test('a second Home account on the same server cannot inherit the notification credential or settings', async () => {
  const { alerts, vault, registered } = setup();
  const url = 'https://home.example.com';
  await alerts.turnOn({ url, token: 'token-one', account: { id: 'one', email: 'one@example.com' } });
  await alerts.change({ showPreview: true });
  expect(await alerts.refresh({ url, token: 'token-two', account: { id: 'two', email: 'two@example.com' } })).toBeNull();
  expect(registered).toHaveLength(2);
  expect(vault.saved).toEqual({});
  expect(await alerts.collect()).toBe(0);
});
