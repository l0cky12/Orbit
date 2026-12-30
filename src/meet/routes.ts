import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, HttpError, ok, param, type Route } from '../http.js';
import type { Roster } from '../multi-agent/roster.js';
import type { Meetings } from './meetings.js';
import { Recording } from './recording.js';

const empty = z.strictObject({});
// Rebuild the address from the code alone. Never open query strings, nicknames or redirect URLs.
export const MeetLink = z.string().trim().max(2048).regex(/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?(?:[?#]\S*)?$/i, 'Paste a Google Meet link such as https://meet.google.com/abc-defg-hij.');
export const codeOf = (link: string) => new URL(link).pathname.slice(1, 13).toLowerCase();
export const JoinMeeting = z.strictObject({
  link: MeetLink,
  consent: z.literal(true),
  useModel: z.boolean(),
  replies: z.boolean(),
  signedIn: z.boolean(),
}).transform(({ link, useModel, replies, signedIn }) => ({
  code: codeOf(link), useModel, replies, signedIn,
}));

const RecordMeeting = z.strictObject({
  consent: z.literal(true),
  app: z.string().trim().min(1).max(200).nullable(),
  useModel: z.boolean(),
});
const Heard = z.strictObject({
  captions: z.array(z.strictObject({
    id: z.number().int().positive(), speaker: z.enum(['You', 'Others']), text: z.string().max(20_000),
  })).max(200),
  hearsMeeting: z.boolean(),
  hearsYou: z.boolean(),
  gap: z.boolean(),
});

export function addMeetRoutes(server: Server, meetings: Meetings, roster: Roster) {
  const bot = (request: Parameters<Route[2]>[0]) => {
    const agent = roster.get(param(request, 'bot'));
    if (!agent) throw new HttpError(404, 'There is no such Bot.');
    return agent;
  };
  addRoutes(server, [
    ['GET', '/v1/meetings/bots/:bot', async (request) => {
      await request.canStoreText();
      return ok(meetings.view(bot(request).id));
    }],
    ['POST', '/v1/meetings/bots/:bot/join', async (request) => {
      const start = await request.body(JoinMeeting);
      await request.canStoreText();
      const agent = bot(request);
      meetings.join(agent, start);
      return ok(meetings.view(agent.id), 202);
    }],
    ['POST', '/v1/meetings/bots/:bot/record', async (request) => {
      const { app, useModel } = await request.body(RecordMeeting);
      await request.canStoreText();
      const agent = bot(request);
      meetings.record(agent, { app, useModel });
      return ok(meetings.view(agent.id), 202);
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/captions', async (request) => {
      const heard = await request.body(Heard);
      await request.canStoreText();
      const meeting = meetings.active(bot(request).id, param(request, 'id'));
      if (!(meeting instanceof Recording) || !meeting.hear(heard)) throw new HttpError(409, 'This recording is over.');
      return ok({});
    }],
    ['POST', '/v1/meetings/bots/:bot/sign-in', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      meetings.signIn(id);
      return ok(meetings.view(id), 202);
    }],
    ['DELETE', '/v1/meetings/bots/:bot/profile', (request) => {
      const { id } = bot(request);
      meetings.disconnect(id);
      return ok(meetings.view(id));
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/leave', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      meetings.active(id, param(request, 'id')).leave();
      return ok(meetings.view(id), 202);
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/mute', async (request) => {
      const { muted } = await request.body(z.strictObject({ muted: z.boolean() }));
      const { id } = bot(request);
      if (!meetings.active(id, param(request, 'id')).mute(muted)) throw new HttpError(409, 'The Bot only takes notes in this call.');
      return ok(meetings.view(id));
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/skip-summary', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      const meeting = meetings.active(id, param(request, 'id'));
      if (!meeting.skipSummary()) throw new HttpError(409, 'There is no summary in progress.');
      return ok(meetings.view(id), 202);
    }],
    ['GET', '/v1/meetings/bots/:bot/notes/:id', async (request) => {
      await request.canStoreText();
      return ok(meetings.read(bot(request).id, param(request, 'id')));
    }],
    ['DELETE', '/v1/meetings/bots/:bot/notes/:id', (request) => {
      const { id } = bot(request);
      meetings.remove(id, param(request, 'id'));
      return ok(meetings.view(id));
    }],
  ]);
}
