import type { Server } from 'node:http';
import { addRoutes, ok } from '../http.js';
import { PackChange, Preview } from './market-catalog.js';
import type { SkillPacks } from './skill-packs.js';

export function addMarketRoutes(server: Server, packs: SkillPacks, hasBot: (id: string) => boolean) {
  addRoutes(server, [
    ['GET', '/v1/skill-packs', () => ok(packs.overview())],
    ['POST', '/v1/skill-packs/refresh', async ({ signal }) => ok(await packs.refresh(signal))],
    ['POST', '/v1/skill-packs/preview', async (request) => ok(await packs.preview(await request.body(Preview), request.signal))],
    ['POST', '/v1/skill-packs/decision', async (request) => {
      const change = await request.body(PackChange);
      if (change.kind === 'download') await request.canStoreText();
      return ok(await packs.change(change, hasBot, request.signal));
    }],
  ]);
}
