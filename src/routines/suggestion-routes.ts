import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, ok, param, RoutineFields } from '../http.js';
import type { Routines } from './routines.js';
import { Timezone } from './suggestion-recipes.js';
import type { RoutineSuggestions } from './suggestions.js';

const BotId = z.string().min(1).max(200);
const Settings = z.strictObject({ enabled: z.boolean(), resetDismissals: z.boolean().optional() });
const Review = z.strictObject({ review: z.string().regex(/^[a-f0-9]{64}$/) });
const Suggest = z.strictObject({ botId: BotId, turnId: z.string().min(1).max(200), timezone: Timezone });
const Draft = RoutineFields.extend({
  botId: BotId,
  schedule: RoutineFields.shape.schedule.refine((schedule) => schedule.kind !== 'event', 'Choose a timed schedule.'),
});

export function addSuggestionRoutes(server: Server, suggestions: RoutineSuggestions, routines: Routines) {
  addRoutes(server, [
    ['GET', '/v1/routines/suggestions/settings', () => ok(suggestions.settings())],
    ['PUT', '/v1/routines/suggestions/settings', async (request) => {
      const { enabled, resetDismissals } = await request.body(Settings);
      return ok(suggestions.configure(enabled, resetDismissals));
    }],
    ['GET', '/v1/routines/:id/read-access', (request) => ok(suggestions.readAccess(routines, param(request, 'id')))],
    ['POST', '/v1/routines/:id/read-access', async (request) => {
      const { review } = await request.body(Review);
      return ok(suggestions.readAccess(routines, param(request, 'id'), review));
    }],
    ['POST', '/v1/sessions/:id/routine-suggestions', async (request) => {
      const { botId, turnId, timezone } = await request.body(Suggest);
      return ok({ suggestion: suggestions.offer(param(request, 'id'), { botId, turnId, timezone }) });
    }],
    ['POST', '/v1/sessions/:id/routine-suggestions/:offerId/dismiss', async (request) => {
      await request.body(z.strictObject({}));
      return ok(suggestions.dismiss(param(request, 'id'), param(request, 'offerId')));
    }],
    ['POST', '/v1/sessions/:id/routine-suggestions/:offerId/create', async (request) => {
      const draft = await request.body(Draft);
      await request.canStoreText();
      return ok(suggestions.create(routines, param(request, 'id'), param(request, 'offerId'), draft), 201);
    }],
  ]);
}
