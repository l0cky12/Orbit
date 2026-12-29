import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, addStreams, HttpError, ok, param, Persona } from '../http.js';
import type { Providers } from '../providers.js';
import { VoiceCall } from '../voice/call-mode.js';
import type { VoiceCalls } from './calls.js';

const Turn = z.strictObject({ turnId: z.string().min(1).max(100), text: z.string().trim().min(1).max(20_000), heard: z.string().max(20_000).optional(), joins: z.boolean().optional(), aside: z.boolean().optional() });
const Cursor = z.coerce.number().int().min(0).default(0);

export function addVoiceCallRoutes(server: Server, { calls, selection }: { calls: VoiceCalls; selection: Providers['selection'] }): void {
  const NewCall = z.strictObject({ voiceCall: VoiceCall, selection: selection.optional(), persona: Persona.optional() });
  addRoutes(server, [
    ['POST', '/v1/sessions/:id/voice-calls', async (request) => {
      const wanted = await request.body(NewCall);
      await request.canStoreText();
      return ok(await calls.open(param(request, 'id'), wanted), 201);
    }],
    ['POST', '/v1/voice-calls/:call/turns', async (request) => {
      const turn = await request.body(Turn);
      await request.canStoreText();
      await calls.turn(param(request, 'call'), turn);
      return ok({ result: 'started' }, 202);
    }],
    ['POST', '/v1/voice-calls/:call/end', async (request) => {
      await calls.end(param(request, 'call'));
      return ok({ result: 'ended' });
    }],
    ['GET', '/v1/voice-calls/:call/report', (request) => ok(calls.report(param(request, 'call')))],
  ]);
  addStreams(server, [['/v1/voice-calls/:call/stream', ({ params, url }, closed) => {
    if (!params.call) throw new HttpError(404, 'there is no such call');
    return calls.follow(params.call, Cursor.parse(url.searchParams.get('after') ?? undefined), closed);
  }]]);
}
