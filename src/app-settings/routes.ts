import type { Server } from 'node:http';
import { addRoutes, ok } from '../http.js';
import { Sync, type AppSettings } from './app-settings.js';

export const addAppSettingsRoutes = (server: Server, settings: AppSettings) =>
  addRoutes(server, [['POST', '/v1/desktop/settings', async (request) => ok({ changes: settings.sync(await request.body(Sync)) })]]);
