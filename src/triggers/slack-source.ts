import { z } from 'zod';
import type { ChannelKind, KnownChannel, KnownUser } from '../connectors/slack/directory.js';
import { plainName } from '../connectors/slack/directory.js';

export const SlackEventType = z.enum(['message', 'app_mention', 'reaction_added']);
export type SlackEventType = z.infer<typeof SlackEventType>;

export type SlackPayload = {
  workspace: { id: string; name: string };
  channel: KnownChannel;
  sender: KnownUser;
  /** The text of a message, or the name of the emoji of a reaction. */
  text: string;
  ts: string;
  thread: string | null;
};
/** The shape that every trigger source gives, so one pipeline can take events of all of them. */
export type SlackTriggerEvent = { source: 'slack'; type: SlackEventType; dedupeKey: string; payload: SlackPayload; receivedAt: string };

/** What a Slack event says before the names of its channel and its sender are looked up. `isBot` is null when the event does not name a bot, because that alone does not prove a person. `kind` is null for a mention and a reaction, whose events do not tell it. */
export type SlackSignal = { team: string; type: SlackEventType; channel: string; kind: ChannelKind | null; sender: string; isBot: true | null; text: string; ts: string; thread: string | null; dedupeKey: string };

/** The identities that Skydocked posts under, in every connected workspace. A shared channel shows the bot of one workspace to another. */
export type OwnBots = { users: ReadonlySet<string>; bots: ReadonlySet<string> };

/** Slack says of its own Slackbot that it is not a bot. */
const SLACKBOT = 'USLACKBOT';

const KINDS: Partial<Record<string, ChannelKind>> = { channel: 'channel', group: 'channel', im: 'dm', mpim: 'dm' };

const Sender = { user: z.string().optional(), bot_id: z.string().optional() };
const Written = z.object({
  type: z.enum(['message', 'app_mention']),
  subtype: z.string().optional(),
  channel: z.string(),
  channel_type: z.string().optional(),
  text: z.string().default(''),
  ts: z.string(),
  thread_ts: z.string().optional(),
  ...Sender,
});
const Reacted = z.object({ type: z.literal('reaction_added'), reaction: z.string(), event_ts: z.string(), item: z.object({ type: z.literal('message'), channel: z.string(), ts: z.string() }), ...Sender });
const Callback = z.object({ type: z.literal('event_callback'), team_id: z.string(), event: z.union([Written, Reacted]) });

/** Edits, deletions, joins and other notices are messages to Slack too. Only these subtypes are something that somebody wrote. */
const WRITTEN_SUBTYPES = new Set([undefined, 'file_share', 'thread_broadcast', 'me_message', 'bot_message']);

/** Reads an Events API payload. Answers null for what no trigger may see, and always for what Skydocked itself posted. */
export function readSlackEvent(raw: unknown, own: OwnBots): SlackSignal | null {
  const parsed = Callback.safeParse(raw);
  if (!parsed.success) return null;
  const { team_id: team, event } = parsed.data;
  const { user, bot_id: bot } = event;
  const isBot = bot !== undefined || user === SLACKBOT ? true : null;
  if ((user !== undefined && own.users.has(user)) || (bot !== undefined && own.bots.has(bot))) return null;
  const sender = user ?? bot;
  if (sender === undefined) return null;
  if (event.type === 'reaction_added') {
    const { reaction, event_ts: at, item } = event;
    return { team, type: event.type, channel: item.channel, kind: null, sender, isBot, text: reaction, ts: item.ts, thread: null, dedupeKey: `slack:${team}:${item.channel}:${item.ts}:${sender}:${reaction}:${at}` };
  }
  if (!WRITTEN_SUBTYPES.has(event.subtype)) return null;
  const { channel, channel_type: kind = '', text, ts, thread_ts: thread = null } = event;
  // Slack sends a mention twice, as a message and as an app_mention, so both have the key of the one message.
  return { team, type: event.type, channel, kind: KINDS[kind] ?? null, sender, isBot, text, ts, thread, dedupeKey: `slack:${team}:${channel}:${ts}` };
}

const Terms = z.array(z.string().trim().min(1).max(100)).max(50).default([]);
export const SlackFilter = z.strictObject({
  events: z.array(SlackEventType).min(1).transform((events) => [...new Set(events)]),
  where: z.enum(['anywhere', 'channels', 'dms']).default('anywhere'),
  channels: Terms.describe('Names or IDs. Empty means every channel.'),
  senders: Terms.describe('Handles or IDs. Empty means everybody.'),
  keywords: Terms.describe('Any one of them, in the text or as the name of the emoji. Empty means every text.'),
  bots: z.boolean().default(false).describe('Also takes events of other bots'),
});
export type SlackFilter = z.infer<typeof SlackFilter>;

const PLACES: Record<Exclude<SlackFilter['where'], 'anywhere'>, ChannelKind> = { channels: 'channel', dms: 'dm' };
const names = (wanted: string[], { id, name }: { id: string; name: string | null }) => wanted.length === 0 || wanted.some((each) => each === id || (name !== null && plainName(each) === name.toLowerCase()));

/** Runs on this computer with no model call, so an event that does not match costs nothing. */
export function matchesSlackFilter(filter: SlackFilter, { type, payload: { channel, sender, text } }: SlackTriggerEvent): boolean {
  const said = text.toLowerCase();
  return (
    filter.events.includes(type) &&
    (filter.bots || sender.isBot === false) &&
    (filter.where === 'anywhere' || PLACES[filter.where] === channel.kind) &&
    names(filter.channels, channel) &&
    names(filter.senders, { id: sender.id, name: sender.handle }) &&
    (filter.keywords.length === 0 || filter.keywords.some((keyword) => said.includes(keyword.toLowerCase())))
  );
}
