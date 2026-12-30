import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, HttpError, ok, param, type Route } from '../http.js';
import type { Roster } from '../multi-agent/roster.js';
import type { Meetings } from './meetings.js';
import { codeOf, MeetLink } from './invitation.js';
import { AvatarFrame } from './avatar-video.js';
import { Decision, type MeetChat } from './chat.js';

const empty = z.strictObject({});
export const JoinMeeting = z.strictObject({
  link: MeetLink,
  consent: z.literal(true),
  useModel: z.boolean(),
  replies: z.boolean(),
  signedIn: z.boolean(),
  avatarFrame: AvatarFrame.optional(),
}).transform(({ link, useModel, replies, signedIn, avatarFrame }) => ({
  code: codeOf(link), useModel, replies, signedIn, ...(avatarFrame && { avatarFrame }),
}));

export function addMeetRoutes(server: Server, meetings: Meetings, roster: Roster, chat: MeetChat) {
  const bot = (request: Parameters<Route[2]>[0]) => {
    const agent = roster.get(param(request, 'bot'));
    if (!agent) throw new HttpError(404, 'There is no such Bot.');
    return agent;
  };
  const view = (id: string) => ({ ...meetings.view(id), offer: chat.offer(id) });
  addRoutes(server, [
    ['POST', '/v1/meetings/bots/:bot/:id/decide', async (request) => {
      const choice = await request.body(Decision);
      await request.canStoreText();
      const agent = bot(request);
      await chat.decide(agent, param(request, 'id'), choice);
      return ok(view(agent.id));
    }],
    ['GET', '/v1/meetings/bots/:bot', async (request) => {
      await request.canStoreText();
      return ok(view(bot(request).id));
    }],
    ['POST', '/v1/meetings/bots/:bot/join', async (request) => {
      const start = await request.body(JoinMeeting);
      await request.canStoreText();
      const agent = bot(request);
      meetings.join(agent, start);
      chat.forget(agent.id);
      return ok(view(agent.id), 202);
    }],
    ['POST', '/v1/meetings/bots/:bot/sign-in', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      meetings.signIn(id);
      return ok(view(id), 202);
    }],
    ['DELETE', '/v1/meetings/bots/:bot/profile', (request) => {
      const { id } = bot(request);
      meetings.disconnect(id);
      return ok(view(id));
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/private-tab', async (request) => {
      const { action } = await request.body(z.strictObject({ action: z.enum(['preview', 'popOut', 'dock']) }));
      await request.canStoreText();
      const meeting = meetings.active(bot(request).id, param(request, 'id'));
      const tab = meeting.privateTab;
      if (!tab) throw new HttpError(409, 'The private Meet tab is unavailable.');
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3000)]);
      const view = await tab.control(action, signal).catch(() => null);
      if (!view || meeting.privateTab !== tab) throw new HttpError(409, 'The private Meet tab did not respond.');
      return ok(view);
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/leave', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      meetings.active(id, param(request, 'id')).leave();
      return ok(view(id), 202);
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/mute', async (request) => {
      const { muted } = await request.body(z.strictObject({ muted: z.boolean() }));
      const { id } = bot(request);
      if (!meetings.active(id, param(request, 'id')).mute(muted)) throw new HttpError(409, 'The Bot only takes notes in this call.');
      return ok(view(id));
    }],
    ['POST', '/v1/meetings/bots/:bot/:id/skip-summary', async (request) => {
      await request.body(empty);
      const { id } = bot(request);
      const meeting = meetings.active(id, param(request, 'id'));
      if (!meeting.skipSummary()) throw new HttpError(409, 'There is no summary in progress.');
      return ok(view(id), 202);
    }],
    ['GET', '/v1/meetings/bots/:bot/notes/:id', async (request) => {
      await request.canStoreText();
      return ok(meetings.read(bot(request).id, param(request, 'id')));
    }],
    ['DELETE', '/v1/meetings/bots/:bot/notes/:id', (request) => {
      const { id } = bot(request);
      meetings.remove(id, param(request, 'id'));
      return ok(view(id));
    }],
  ]);
}
