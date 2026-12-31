import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, ok, param } from '../http.js';
import type { Recordings } from './recordings.js';

const empty = z.strictObject({});
const Ms = z.number().int().min(0).max(24 * 60 * 60_000);
const On = <Name extends string>(name: Name) => z.strictObject({ [name]: z.boolean() } as Record<Name, z.ZodBoolean>);
const Begin = z.strictObject({ app: z.string().trim().min(1).max(200).nullable(), hearsYou: z.boolean() });
const Fail = z.strictObject({ reason: z.enum(['no_model', 'no_sound_tools', 'other']), detail: z.string().trim().max(500).default('') });
const Heard = z.strictObject({
  captions: z.array(z.strictObject({
    id: z.number().int().positive(), speaker: z.enum(['You', 'Others']), text: z.string().max(20_000), start: Ms, end: Ms,
  })).max(200),
  hearsMeeting: z.boolean(), hearsYou: z.boolean(), gap: z.boolean(), ended: z.boolean(),
});

/** Nothing here starts a recording by itself. `begin` only answers a start that `claim` gave out, and that comes from a typed message. */
export function addRecordingRoutes(server: Server, recordings: Recordings): void {
  const overview = () => ok(recordings.overview());
  const idOf = (request: Parameters<typeof param>[0]) => param(request, 'id');
  addRoutes(server, [
    ['GET', '/v1/meetings', async (request) => {
      await request.canStoreText();
      return overview();
    }],
    ['PUT', '/v1/meetings/settings', async (request) => {
      recordings.setKeepLocal((await request.body(On('keepLocal'))).keepLocal);
      return overview();
    }],
    ['DELETE', '/v1/meetings/profiles/:id', (request) => {
      recordings.removeProfile(idOf(request));
      return overview();
    }],
    ['POST', '/v1/meetings/recorder/claim', async (request) => {
      await request.body(empty);
      return ok({ start: await recordings.claim(request.signal) });
    }],
    ['GET', '/v1/meetings/:id', async (request) => {
      await request.canStoreText();
      return ok(recordings.open(idOf(request)));
    }],
    ['DELETE', '/v1/meetings/:id', (request) => {
      recordings.remove(idOf(request));
      return overview();
    }],
    ['POST', '/v1/meetings/:id/begin', async (request) => {
      const begun = await request.body(Begin);
      await request.canStoreText();
      recordings.begin(idOf(request), begun);
      return ok({});
    }],
    ['POST', '/v1/meetings/:id/fail', async (request) => {
      const { reason, detail } = await request.body(Fail);
      recordings.fail(idOf(request), reason, detail);
      return ok({});
    }],
    ['POST', '/v1/meetings/:id/captions', async (request) => {
      const heard = await request.body(Heard);
      await request.canStoreText();
      return ok(recordings.hear(idOf(request), heard));
    }],
    ['POST', '/v1/meetings/:id/finish', async (request) => {
      await request.body(empty);
      recordings.finish(idOf(request));
      return ok({});
    }],
    ['POST', '/v1/meetings/:id/stop', async (request) => {
      await request.body(empty);
      recordings.stop(idOf(request));
      return overview();
    }],
    ['POST', '/v1/meetings/:id/mute', async (request) => {
      recordings.mute(idOf(request), (await request.body(On('muted'))).muted);
      return overview();
    }],
    ['POST', '/v1/meetings/:id/local', async (request) => {
      recordings.setLocal(idOf(request), (await request.body(On('local'))).local);
      return overview();
    }],
    ['POST', '/v1/meetings/:id/report', async (request) => {
      await request.body(empty);
      recordings.write(idOf(request));
      return overview();
    }],
  ]);
}
