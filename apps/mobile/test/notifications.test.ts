import { expect, test } from 'vitest';
import { DaemonError } from '../src/api/client';
import { createAlerts, type Phone } from '../src/notifications/alerts';
import type { Device, Message, NotificationsApi, Registration } from '../src/notifications/api';
import { isTime, newWebhook, topicOf } from '../src/notifications/settings';
import { memoryVault } from './helpers';

const link = { url: 'http://100.64.0.1:7718', token: 'secret' };
const message = (body: string): Message => ({ title: 'Orbit', body, link: 'orbit://chat/a', sessionId: 'a', collapseId: body });

function setup({ allowed = true, token = null as string | null } = {}) {
  const devices = new Map<string, Device>();
  const registered: Registration[] = [];
  let waiting: { number: number; message: Message }[] = [];
  const shown: string[] = [];
  const watching = { current: false };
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
    remove: async (id) => devices.delete(id),
    test: async () => 'local',
    async collect(id, after) {
      if (!devices.has(id)) throw missing();
      return waiting.filter(({ number }) => number > after);
    },
    bots: async () => [],
    card: async () => Promise.reject(missing()),
  };
  const phone: Phone = {
    name: 'iPhone',
    allow: async () => allowed,
    pushToken: async () => token,
    show: async ({ body }) => void shown.push(body),
    watch: async () => void (watching.current = true),
    unwatch: async () => void (watching.current = false),
  };
  const vault = memoryVault();
  const alerts = createAlerts({ vault, phone, api: () => api, newId: () => 'phone-1' });
  return { alerts, devices, registered, shown, watching, vault, setWaiting: (next: typeof waiting) => (waiting = next) };
}

test('registers without a push token on a free account, and collects in the background', async () => {
  const { alerts, registered, watching } = setup();
  expect(await alerts.turnOn(link)).toMatchObject({ id: 'phone-1', channel: 'local' });
  expect(registered).toMatchObject([{ apnsToken: null, showPreview: false }]);
  expect(watching.current).toBe(true);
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
  await alerts.change(link, { mutedBots: ['loud'] });
  await alerts.change(link, { showPreview: true });
  expect(registered.at(-1)).toMatchObject({ apnsToken: 'abcd', mutedBots: ['loud'], showPreview: true });
});

test('shows each waiting message once, also when the timer and the background task run together', async () => {
  const { alerts, shown, setWaiting } = setup();
  await alerts.turnOn(link);
  setWaiting([{ number: 1, message: message('one') }, { number: 2, message: message('two') }]);
  expect(await Promise.all([alerts.collect(), alerts.collect()])).toEqual([2, 0]);
  expect(shown).toEqual(['one', 'two']);
});

test('starts to count again when the computer lost its list of phones', async () => {
  const { alerts, devices, shown, setWaiting } = setup();
  await alerts.turnOn(link);
  setWaiting([{ number: 9, message: message('before') }]);
  await alerts.collect();
  devices.clear();
  expect(await alerts.collect()).toBe(0);
  await alerts.refresh(link);
  setWaiting([{ number: 1, message: message('after') }]);
  await alerts.collect();
  expect(shown).toEqual(['before', 'after']);
});

test('turning off forgets the copy of the token, even when the computer does not answer', async () => {
  const { alerts, devices, vault, watching } = setup();
  await alerts.turnOn(link);
  await alerts.turnOff();
  expect([vault.saved, devices.size, watching.current]).toEqual([{}, 0, false]);
  expect(await alerts.refresh(link)).toBeNull();
  expect(await alerts.collect()).toBe(0);
});

test('makes a long random topic, and refuses a server that is not https', () => {
  const zeros = (count: number) => new Uint8Array(count);
  const webhook = newWebhook(' https://ntfy.example.com/base/ ', zeros);
  expect(webhook).toBe(`https://ntfy.example.com/base/orbit-${'0'.repeat(32)}`);
  expect(topicOf(webhook ?? '')).toBe(`orbit-${'0'.repeat(32)}`);
  for (const server of ['', 'ntfy.sh', 'http://ntfy.sh', 'https://', 'https://me:pw@ntfy.sh', 'https://ntfy.sh/?a']) expect(newWebhook(server, zeros)).toBeNull();
  expect(['00:00', '23:59', '7:00', '24:00', ''].map(isTime)).toEqual([true, true, false, false, false]);
});
