import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, HttpError, ok, param, type Route } from '../http.js';
import type { Notifications } from './notifications.js';
import { Registration } from './registration.js';

const DeviceId = z.uuid();
const Collect = z.strictObject({ shown: z.array(z.string().max(100)).max(100).default([]) });

function known<T>(found: T | null, what: string): T {
  if (found === null) throw new HttpError(404, `there is no such ${what}`);
  return found;
}

const routes = (notifications: Notifications): Route[] => [
  ['GET', '/v1/notifications', () => ok({ devices: notifications.devices() })],
  ['GET', '/v1/notifications/bots', () => ok({ bots: notifications.bots() })],
  ['GET', '/v1/notifications/bots/:id', (request) => ok(known(notifications.bot(param(request, 'id')), 'Bot'))],
  ['GET', '/v1/notifications/cards/:id', (request) => ok(known(notifications.card(param(request, 'id')), 'approval card'))],
  ['PUT', '/v1/notifications/devices/:id', async (request) => ok({ device: notifications.register(DeviceId.parse(param(request, 'id')), await request.body(Registration)) })],
  [
    'DELETE',
    '/v1/notifications/devices/:id',
    (request) => {
      if (!notifications.remove(param(request, 'id'))) throw new HttpError(404, 'there is no such device');
      return ok({ removed: true });
    },
  ],
  ['POST', '/v1/notifications/devices/:id/test', async (request) => ok({ channel: known(await notifications.test(param(request, 'id')), 'device') })],
  [
    'POST',
    '/v1/notifications/devices/:id/collect',
    async (request) => ok({ waiting: known(notifications.collect(param(request, 'id'), (await request.body(Collect)).shown), 'device') }),
  ],
];

export const addNotificationRoutes = (server: Server, notifications: Notifications) => addRoutes(server, routes(notifications));
