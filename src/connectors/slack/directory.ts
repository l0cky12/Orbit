import { z } from 'zod';
import { SlackRefusal, type AskSlack } from './api.js';
import { ChannelId, UserId, type Channel } from './workspaces.js';

export type ChannelKind = 'channel' | 'dm';
/** `kind` is null when Slack does not tell. */
export type KnownChannel = { id: string; name: string | null; kind: ChannelKind | null };
/** `isBot` is null when Slack does not tell. */
export type KnownUser = { id: string; handle: string | null; isBot: boolean | null };

const KEEP_MS = 10 * 60_000;
const PAGE = 200;

const Conversation = z.object({
  id: z.string(),
  name: z.string().optional(),
  is_im: z.boolean().default(false),
  is_mpim: z.boolean().default(false),
  is_member: z.boolean().default(false),
  is_private: z.boolean().default(false),
  topic: z.object({ value: z.string() }).optional(),
});
type Conversation = z.infer<typeof Conversation>;
const Cursor = z.object({ next_cursor: z.string().optional() }).optional();

export const plainName = (name: string) => name.trim().replace(/^[#@]/, '').toLowerCase();

async function* pages<T extends { response_metadata?: z.infer<typeof Cursor> }>(read: (cursor: string | undefined) => Promise<T>) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const answer = await read(cursor);
    yield answer;
    cursor = answer.response_metadata?.next_cursor;
    if (!cursor) return;
    if (seen.has(cursor)) throw new Error('Slack repeated a cursor before the directory was complete. Try looking up the ID instead.');
    seen.add(cursor);
  }
}

const channelPages = (ask: AskSlack) => pages((cursor) =>
  ask('conversations.list', { types: 'public_channel,private_channel', exclude_archived: true, limit: PAGE, cursor }, z.object({ channels: z.array(Conversation), response_metadata: Cursor })));

export async function everyChannel(ask: AskSlack): Promise<Conversation[]> {
  const found: Conversation[] = [];
  for await (const { channels } of channelPages(ask)) found.push(...channels);
  return found;
}

export async function findChannel(ask: AskSlack, wanted: string): Promise<Channel> {
  if (ChannelId.safeParse(wanted.trim()).success) {
    const { channel } = await ask('conversations.info', { channel: wanted.trim() }, z.object({ channel: Conversation }));
    return { id: channel.id, name: channel.name ?? channel.id };
  }
  const name = plainName(wanted);
  for await (const { channels } of channelPages(ask)) {
    const found = channels.find((channel) => channel.name === name);
    if (found) return { id: found.id, name };
  }
  throw new Error(`Slack shows no channel named #${name} to the app. Invite the app to it if it is private.`);
}

const Person = z.object({ id: UserId, name: z.string(), deleted: z.boolean().optional() });

export async function findDraftChannel(ask: AskSlack, target: string): Promise<Channel> {
  if (!target.startsWith('@') && !/^[UW][A-Z0-9]{2,20}$/.test(target)) return findChannel(ask, target);
  const person = /^[UW][A-Z0-9]{2,20}$/.test(target)
    ? (await ask('users.info', { user: target }, z.object({ user: Person }))).user
    : await findPerson(ask, plainName(target));
  if (person.deleted) throw new Error(`Slack user @${person.name} is inactive.`);
  const { channel } = await ask('conversations.open', { users: person.id }, z.object({ channel: z.object({ id: ChannelId }) }));
  return { id: channel.id, name: `@${person.name}` };
}

async function findPerson(ask: AskSlack, handle: string): Promise<z.infer<typeof Person>> {
  const users = pages((cursor) => ask('users.list', { limit: PAGE, cursor }, z.object({ members: z.array(Person), response_metadata: Cursor })));
  for await (const { members } of users) {
    const person = members.find(({ name, deleted }) => name === handle && !deleted);
    if (person) return person;
  }
  throw new Error(`Slack shows no active user named @${handle} to the app.`);
}

function whenRefused<T>(unnamed: T): (error: unknown) => T {
  return (error) => {
    if (error instanceof SlackRefusal && !error.isForNow && !error.isFinal) return unnamed;
    throw error;
  };
}

/** Looks up the names that a filter compares. One that Slack does not know stays empty, so a filter on names does not match. A lookup that can work later, or once the user repairs the app, throws. */
export class SlackDirectory {
  readonly #kept = new Map<string, { value: Promise<unknown>; until: number }>();

  channel(ask: AskSlack, team: string, id: string): Promise<KnownChannel> {
    return this.#keep(`${team} ${id}`, async () => {
      const { channel } = await ask('conversations.info', { channel: id }, z.object({ channel: Conversation }));
      return { id, name: channel.name ?? null, kind: channel.is_im || channel.is_mpim ? ('dm' as const) : ('channel' as const) };
    }).catch(whenRefused({ id, name: null, kind: id.startsWith('D') ? ('dm' as const) : null }));
  }

  user(ask: AskSlack, team: string, id: string): Promise<KnownUser> {
    return this.#keep(`${team} ${id}`, async () => {
      const { user } = await ask('users.info', { user: id }, z.object({ user: z.object({ name: z.string(), is_bot: z.boolean().nullable().default(null) }) }));
      return { id, handle: user.name, isBot: user.is_bot };
    }).catch(whenRefused({ id, handle: null, isBot: null }));
  }

  #keep<T>(key: string, load: () => Promise<T>): Promise<T> {
    const kept = this.#kept.get(key);
    if (kept && kept.until > Date.now()) return kept.value as Promise<T>;
    for (const [old, { until }] of this.#kept) if (until <= Date.now()) this.#kept.delete(old);
    const value = load();
    this.#kept.set(key, { value, until: Date.now() + KEEP_MS });
    value.catch(() => this.#kept.delete(key));
    return value;
  }
}
