import { z } from 'zod';
import type { AskSlack } from './api.js';
import { everyChannel, findChannel } from './directory.js';

export type SlackTool = { name: string; description: string; readOnly: boolean; input: z.ZodObject; run(input: unknown, ask: AskSlack): Promise<unknown> };

function tool<Input extends z.ZodRawShape>(readOnly: boolean, name: string, description: string, shape: Input, run: (input: z.infer<z.ZodObject<Input>>, ask: AskSlack) => Promise<unknown>): SlackTool {
  const input = z.object(shape);
  return { name, description, readOnly, input, run: (values, ask) => run(input.parse(values), ask) };
}

export const SLACK_SERVER = 'orbit-slack';
const HISTORY_PAGE = 200;
const HISTORY_PAGES = 5;
export const MAX_POST_LENGTH = 4_000;

const ChannelName = z.string().min(1).max(100).describe('A channel, such as #general, or its ID');
const Timestamp = z.string().regex(/^\d{1,12}\.\d{1,9}$/, 'must be the ts of a Slack message');
const Limit = z.number().int().min(1).max(100).default(20);
const Message = z.object({
  ts: z.string(),
  user: z.string().optional(),
  username: z.string().optional(),
  bot_id: z.string().optional(),
  text: z.string().default(''),
  thread_ts: z.string().optional(),
  reply_count: z.number().optional(),
});
const Messages = z.object({ messages: z.array(Message), has_more: z.boolean().default(false), response_metadata: z.object({ next_cursor: z.string().optional() }).optional() });
const shown = ({ ts, user, username, bot_id: bot, text, thread_ts: thread, reply_count: replies }: z.infer<typeof Message>) => ({ ts, from: user ?? username ?? bot, text, thread, replies });

export const TOOLS: SlackTool[] = [
  tool(true, 'list_channels', 'Lists the channels that the Slack app can see. It can read only the channels it is a member of.', { name: z.string().max(100).optional().describe('A part of the name') }, async ({ name = '' }, ask) =>
    (await everyChannel(ask))
      .filter((channel) => channel.name?.includes(name.replace(/^#/, '').toLowerCase()))
      .map(({ id, name: called, is_member: isMember, is_private: isPrivate, topic }) => ({ id, name: called, isMember, isPrivate, topic: topic?.value })),
  ),
  tool(
    true,
    'read_messages',
    'Reads the newest messages of a channel, or the replies of one thread.',
    { channel: ChannelName, thread: Timestamp.optional().describe('The ts of the first message of a thread'), before: Timestamp.optional().describe('Reads only messages older than this ts'), limit: Limit },
    async ({ channel, thread, before, limit }, ask) => {
      const { id } = await findChannel(ask, channel);
      const { messages, has_more: hasMore } = await ask(thread === undefined ? 'conversations.history' : 'conversations.replies', { channel: id, ts: thread, latest: before, limit }, Messages);
      return { messages: messages.map(shown), hasMore };
    },
  ),
  tool(
    true,
    'search_messages',
    `Finds the messages of one channel that contain a text. It looks through the newest ${HISTORY_PAGE * HISTORY_PAGES} messages and not at replies in threads, because Slack has no search for bots.`,
    { channel: ChannelName, text: z.string().min(1).max(200), limit: Limit },
    async ({ channel, text, limit }, ask) => {
      const { id } = await findChannel(ask, channel);
      const found: z.infer<typeof Message>[] = [];
      let searched = 0;
      let cursor: string | undefined;
      for (let page = 0; page < HISTORY_PAGES && found.length < limit; page++) {
        const answer = await ask('conversations.history', { channel: id, limit: HISTORY_PAGE, cursor }, Messages);
        searched += answer.messages.length;
        found.push(...answer.messages.filter((message) => message.text.toLowerCase().includes(text.toLowerCase())));
        cursor = answer.response_metadata?.next_cursor;
        if (!cursor) break;
      }
      return { searched, reachedTheStart: !cursor, messages: found.slice(0, limit).map(shown) };
    },
  ),
  tool(
    false,
    'post_message',
    'Posts a message to a channel or a thread. The user sees the exact text and channel first, and approves or denies it. Do not use this for a routine that has a "Deliver to Slack" line: Skydocked posts its last reply there by itself.',
    {
      channel: ChannelName,
      thread: Timestamp.optional().describe('The ts of the message to answer in its thread'),
      text: z.string().min(1).max(MAX_POST_LENGTH).describe('Slack mrkdwn: *bold*, _italic_, <https://example.com|a link>'),
    },
    async ({ channel, thread, text }, ask) => {
      const { id } = await findChannel(ask, channel);
      return ask('chat.postMessage', { channel: id, thread_ts: thread, text }, z.object({ channel: z.string(), ts: z.string() }));
    },
  ),
];
