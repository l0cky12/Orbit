import type { Server } from 'node:http';
import type { MovedBots } from '../boxes/moved-bots.js';
import { addRoutes, HttpError, ok, param } from '../http.js';
import { errorMessage } from '../logger.js';
import { Sync, type AppSettings } from './app-settings.js';

export const addAppSettingsRoutes = (server: Server, settings: AppSettings, moved: MovedBots) =>
  addRoutes(server, [
    ['POST', '/v1/desktop/settings', async (request) => ok({ changes: settings.sync(await request.body(Sync)), computers: moved.list() })],
    [
      'DELETE',
      '/v1/desktop/bots/:id/computer',
      async (request) => {
        await moved.bringBack(param(request, 'id')).catch((error: unknown) => {
          throw new HttpError(409, errorMessage(error));
        });
        return ok({ computers: moved.list() });
      },
    ],
  ]);
