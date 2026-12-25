import { z } from 'zod';
import type { DaemonClient } from '../api/client';

const seg = encodeURIComponent;

const QuietHours = z.object({ start: z.string(), end: z.string(), timezone: z.string() });
export type QuietHours = z.infer<typeof QuietHours>;
const Channel = z.enum(['apns', 'webhook', 'local']);
export type Channel = z.infer<typeof Channel>;
const Settings = z.object({ webhook: z.string().nullable(), mutedBots: z.array(z.string()), quietHours: QuietHours.nullable(), showPreview: z.boolean() });
export type NotificationSettings = z.infer<typeof Settings>;
const Device = Settings.extend({ id: z.string(), channel: Channel });
export type Device = z.infer<typeof Device>;
const Message = z.object({ title: z.string(), body: z.string(), link: z.string(), sessionId: z.string().nullable(), collapseId: z.string() });
export type Message = z.infer<typeof Message>;
const Waiting = z.object({ entry: z.string(), message: Message });
const Bot = z.object({ id: z.string(), name: z.string(), sessionId: z.string() });
export type Bot = z.infer<typeof Bot>;

type Requests = Pick<DaemonClient, 'request'>;
export type Registration = NotificationSettings & { apnsToken: string | null };

export const notificationsApi = (client: Requests) => {
  const device = (id: string) => `/v1/notifications/devices/${seg(id)}`;
  return {
    devices: async () => (await client.request('/v1/notifications', z.object({ devices: z.array(Device) }))).devices,
    register: async (id: string, registration: Registration) => (await client.request(device(id), z.object({ device: Device }), { method: 'PUT', body: registration })).device,
    remove: (id: string) => client.request(device(id), z.unknown(), { method: 'DELETE' }),
    test: async (id: string) => (await client.request(`${device(id)}/test`, z.object({ channel: Channel }), { method: 'POST', body: {} })).channel,
    collect: async (id: string, shown: readonly string[]) => (await client.request(`${device(id)}/collect`, z.object({ waiting: z.array(Waiting) }), { method: 'POST', body: { shown } })).waiting,
    bots: async () => (await client.request('/v1/notifications/bots', z.object({ bots: z.array(Bot) }))).bots,
    bot: (id: string) => client.request(`/v1/notifications/bots/${seg(id)}`, Bot),
    card: (id: string) => client.request(`/v1/notifications/cards/${seg(id)}`, z.object({ sessionId: z.string() })),
  };
};
export type NotificationsApi = ReturnType<typeof notificationsApi>;
