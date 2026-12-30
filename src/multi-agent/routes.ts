import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, HttpError, ok, param, type Route } from '../http.js';
import type { Selection } from '../selection.js';
import type { Orchestrator } from './orchestrator.js';
import type { Agent } from './roster.js';
import { Refused } from './schema.js';

const Id = z.string().min(1).max(200);
const Title = z.string().trim().min(1).max(200);
const Members = z.array(Id).max(20);
const CreateRoom = z.strictObject({ title: Title, members: Members });
const UpdateRoom = z.strictObject({
  title: Title.optional(), members: Members.optional(), replyMode: z.enum(['auto', 'everyone', 'speaker']).optional(), speaker: Id.nullable().optional(),
}).refine(({ replyMode, speaker }) => replyMode === undefined || (replyMode === 'speaker') === (speaker != null), {
  message: 'Choose a Bot only for Speaker mode.',
});
const PostToRoom = z.strictObject({ text: z.string().trim().min(1).max(100_000), id: z.string().min(1).max(100).optional() });
const Nothing = z.strictObject({});
const REFUSED_STATUS: Record<Refused['kind'], number> = { missing: 404, invalid: 400, conflict: 409, queued: 409 };

const answeringRefusals = ([method, path, handle]: Route): Route => [
  method,
  path,
  async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      throw error instanceof Refused ? new HttpError(REFUSED_STATUS[error.kind], error.message) : error;
    }
  },
];

function routes(team: Orchestrator, selection: z.ZodType<Selection>, shared: () => boolean, settingsWait: () => boolean): Route[] {
  const SyncAgents = z.strictObject({
    agents: z.array(z.strictObject({ id: Id, name: z.string().trim().min(1).max(200), about: z.string().max(400).optional(), instructions: z.string().max(4_000), selection: selection.nullable().default(null), sessionId: Id })).max(200),
  });
  const agents = (created: Agent[] = []) => ok({
    agents: team.roster.list().map(({ id, name, sessionId }) => ({ id, name, sessionId })),
    ...(created.length && { created }),
  });
  return [
    ['GET', '/v1/agents', () => agents()],
    [
      'PUT',
      '/v1/agents',
      async (request) => {
        await request.canStoreText();
        const { agents: replacement } = await request.body(SyncAgents);
        if (shared()) throw new HttpError(409, 'Save Bots through the Skydocked Home profile so another device cannot overwrite them.');
        return agents(team.syncDesktop(replacement));
      },
    ],
    [
      'GET',
      '/v1/subagents',
      ({ url: { searchParams } }) => {
        const agentId = searchParams.get('agent');
        const sessionId = agentId === null ? searchParams.get('session') : (team.roster.get(agentId)?.sessionId ?? null);
        if (agentId === null && sessionId === null) throw new Refused('invalid', 'name an agent or a session');
        return ok({ subagents: sessionId === null ? [] : team.subagents.list([sessionId]) });
      },
    ],
    [
      'POST',
      '/v1/subagents/:id/stop',
      async (request) => {
        await request.body(Nothing);
        return ok({ subagent: await team.subagents.stop(param(request, 'id'), 'user') });
      },
    ],
    ['GET', '/v1/rooms', () => ok({ rooms: team.rooms.list(), ...(team.roster.hasPending() && { pendingBots: true }), ...(settingsWait() && { pendingSettings: true }) })],
    [
      'POST',
      '/v1/rooms',
      async (request) => {
        await request.canStoreText();
        const { title, members } = await request.body(CreateRoom);
        return ok({ room: team.rooms.create(title, members) }, 201);
      },
    ],
    ['GET', '/v1/rooms/:id', (request) => ok({ room: team.rooms.view(param(request, 'id')) })],
    [
      'PATCH',
      '/v1/rooms/:id',
      async (request) => {
        await request.canStoreText();
        return ok({ room: team.rooms.update(param(request, 'id'), await request.body(UpdateRoom)) });
      },
    ],
    [
      'DELETE',
      '/v1/rooms/:id',
      (request) => {
        team.rooms.remove(param(request, 'id'));
        return ok({ removed: true });
      },
    ],
    [
      'POST',
      '/v1/rooms/:id/messages',
      async (request) => {
        await request.canStoreText();
        const { text, id } = await request.body(PostToRoom);
        const result = team.rooms.post(param(request, 'id'), text, id);
        team.reconcile();
        return ok({ result }, 202);
      },
    ],
    [
      'POST',
      '/v1/rooms/:id/stop',
      async (request) => {
        await request.body(Nothing);
        await team.rooms.stop(param(request, 'id'));
        return ok({ stopped: true });
      },
    ],
  ];
}

export const addMultiAgentRoutes = (server: Server, team: Orchestrator, selection: z.ZodType<Selection>, shared: () => boolean, settingsWait: () => boolean) =>
  addRoutes(server, routes(team, selection, shared, settingsWait).map(answeringRefusals));
