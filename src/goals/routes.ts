import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, ok, param } from '../http.js';
import type { Goals } from './goals.js';

const Text = z.string().trim().min(1).max(500);
const Create = z.strictObject({
  source: z.strictObject({ kind: z.enum(['chat', 'routine']), id: z.string().min(1).max(200) }),
  outcome: Text, nextStep: Text, trigger: Text,
});
const Close = z.strictObject({ pauseSchedule: z.boolean() });

export function addGoalRoutes(server: Server, goals: Goals): void {
  addRoutes(server, [
    ['GET', '/v1/goals', () => ok({ goals: goals.list() })],
    ['POST', '/v1/goals', async (request) => {
      await request.canStoreText();
      return ok(goals.create(await request.body(Create)), 201);
    }],
    ['GET', '/v1/goals/:id', (request) => ok(goals.detail(param(request, 'id')))],
    ['POST', '/v1/goals/:id/close', async (request) => ok(goals.close(param(request, 'id'), (await request.body(Close)).pauseSchedule))],
  ]);
}
