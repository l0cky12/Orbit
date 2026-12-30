import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../http.js';
import type { Agent } from '../multi-agent/roster.js';
import { defaults, reviewAction } from '../permissions.js';
import type { Providers } from '../providers.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import type { ToolRegistry } from '../tools.js';
import { AvatarFrame } from './avatar-video.js';
import type { ChatNotes } from './chat-notes.js';
import type { Meetings } from './meetings.js';

export const Decision = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('cancel') }),
  z.strictObject({
    mode: z.enum(['notes', 'replies']), token: z.uuid(), code: z.string(),
    useModel: z.literal(true), entry: z.enum(['assisted', 'manual', 'automatic', 'automaticChrome', 'integrated', 'integratedAssisted', 'assistedBackground']).optional(),
    // Previous desktops send manual:true for a single manual invitation.
    manual: z.literal(true).optional(),
    avatarFrame: AvatarFrame.optional(),
  }).refine(choice => !choice.manual || !choice.entry, 'Choose a single guest entry method'),
]);

type Pending = {
  id: string; token: string; session: string; codes: string[]; name: string;
  selection: string; expires: number;
};
type Options = {
  meetings: Meetings; chat: ChatNotes; tools: ToolRegistry; providers: Providers; secrets: Secrets;
  reviewer: Selection | null | undefined;
  localBot(bot: string): Agent | null;
};
const expired = () => new HttpError(409, 'This invitation changed or expired. Check the card or send the link again.');
const denied = 'Your permission settings block joining this meeting.';
const nameOf = (bot: Agent) => bot.name.replace(/\s+/g, ' ').trim().slice(0, 40);

/** One private desktop owner per daemon. A restart, reset or replacement invalidates the pending choice. */
export class MeetChat {
  readonly #pending = new Map<string, Pending>();
  constructor(private options: Options) {}

  forget(bot: string) {
    this.#pending.delete(bot);
  }

  offer(bot: string) {
    const pending = this.#pending.get(bot);
    if (!pending) return null;
    const current = this.options.localBot(bot);
    if (!current || current.sessionId !== pending.session || Date.now() > pending.expires) {
      this.forget(bot);
      return null;
    }
    const selection = JSON.stringify(current.selection);
    if (nameOf(current) !== pending.name || selection !== pending.selection) {
      Object.assign(pending, { token: randomUUID(), name: nameOf(current), selection });
    }
    const { id, token, codes, name } = pending;
    return { id, token, codes, name,
      provider: current.selection?.provider ?? this.options.providers.configured };
  }

  /** Called only for a direct message to the Bot's own local chat, before routing any model tasks. */
  message(bot: Agent, codes: string[], command: 'peek' | 'finish' | undefined): { notice: string; meetingId?: string } | undefined {
    const { meetings, tools } = this.options;
    const { active, history } = meetings.view(bot.id);
    if (active?.status === 'refused') {
      const surface = active.integrated ? 'private tab' : 'guest window';
      if (command === 'finish' && meetings.inChat(active.id, bot.sessionId) && tools.ruleFor('control_meeting') !== 'deny') {
        meetings.active(bot.id, active.id).leave();
        return { notice: `I’m closing the ${surface}. I didn’t join the call.` };
      }
      return { notice: `I couldn’t join. Close the ${surface} when you’ve finished reading Meet’s message.` };
    }
    if (codes.length) {
      if (tools.ruleFor('join_meeting') === 'deny') return { notice: denied };
      if (active) return { notice: 'I already have a meeting open. Finish it before sending another link.' };
      const id = randomUUID();
      this.#pending.set(bot.id, {
        id, token: randomUUID(), session: bot.sessionId, codes, name: nameOf(bot), selection: JSON.stringify(bot.selection),
        expires: Date.now() + 30 * 60_000,
      });
      return { notice: codes.length > 1 ? 'Which Google Meet should I join?' : 'Can people talk to me in this call?', meetingId: id };
    }
    if (!active) {
      // The host can end the call just before the owner asks to finish it. Reuse the saved record.
      const latest = history[0];
      if (command !== 'finish' || !latest || this.offer(bot.id) || !meetings.inChat(latest.id, bot.sessionId)
        || Date.now() - Date.parse(latest.finishedAt) > 10 * 60_000) return;
      if (tools.ruleFor('read_meeting_notes') === 'deny') return { notice: 'Your settings block reading meeting notes.' };
      return { notice: latest.notice || 'Meeting ended', meetingId: latest.id };
    }
    const call = meetings.active(bot.id, active.id);
    if (call.session !== bot.sessionId) return { notice: 'This meeting was started in the meeting window. Open View meeting to see its private notes.' };
    if (active.status === 'finishing' || active.status === 'leaving') return { notice: 'I’m finishing this call’s notes. The recap will appear here.' };
    if (command === 'finish') {
      if (tools.ruleFor('control_meeting') === 'deny') return { notice: 'Your settings block this command. Use Leave meeting on the card.' };
      call.leave();
      return { notice: 'I’m leaving and saving this call’s notes.' };
    }
    if (tools.ruleFor('read_meeting_notes') === 'deny') return { notice: 'Your settings block reading meeting notes.' };
    return { notice: call.soFar() };
  }

  async decide(agent: Agent, id: string, choice: z.infer<typeof Decision>) {
    const { meetings, tools, chat, providers, secrets, reviewer } = this.options;
    const bot = agent.id;
    const pending = this.#pending.get(bot);
    if (!pending || pending.id !== id || !this.offer(bot)) throw expired();
    if (choice.mode === 'cancel') return this.forget(bot);
    const { token, code, useModel, avatarFrame } = choice;
    if (pending.token !== token || !pending.codes.includes(code)) throw expired();
    const replies = choice.mode === 'replies';
    const settings = tools.permissions ?? defaults;
    if (tools.ruleFor('join_meeting') === 'deny') throw new HttpError(403, denied);
    if (settings.neverAllow.length || settings.neverAsk.some((rule) => /\bnever\s+allow\b/i.test(rule))) {
      const selection = settings.reviewer === undefined ? reviewer : settings.reviewer;
      const provider = providers.resolve(selection ?? (selection === null ? agent.selection : providers.reviewerFor(agent.selection)));
      const input = { link: 'https://meet.google.com/' + code, replies, signedIn: false, useModel, ...(avatarFrame && { avatarVideo: true }) };
      const verdict = await reviewAction(provider, secrets.redactDeep(settings), { name: 'join_meeting', input, secret: false },
        ['Join this Google Meet now as a guest and take notes' + (replies ? ' with public chat replies.' : ' without chat.') + (avatarFrame ? ' Share the Bot’s avatar as video.' : '')], AbortSignal.timeout(60_000));
      if (verdict === 'unclear' || verdict.match === 'block') throw new HttpError(403, 'Could not clear this meeting under your Never allow rules.');
    }
    // Recheck after any asynchronous review. Claim and start synchronously, so two clicks cannot both win.
    if (this.offer(bot)?.token !== token || (tools.permissions ?? defaults) !== settings) throw expired();
    if (tools.ruleFor('join_meeting') === 'deny') throw new HttpError(403, denied);
    const session = pending.session;
    const entry = choice.manual ? 'manual' : choice.entry;
    meetings.join(agent, { code, signedIn: false, replies, useModel, ...(entry && { entry }), ...(avatarFrame && { avatarFrame }) }, {
      id, session,
      request: (question) => chat.post(session, 'For your review, someone asked in Meet, “' + question + '”\nI haven’t taken any action. Please confirm the details privately if you want to follow up.'),
      ended: ({ notes, notice }) => {
        if (notes) chat.post(session, 'I’ve left the call. Here are my notes:\n\n' + notes + (notice ? '\n\n' + notice : ''), id);
      },
    });
    this.forget(bot);
  }
}
