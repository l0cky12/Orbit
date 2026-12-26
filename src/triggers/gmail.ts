import { z } from 'zod';
import { GoogleRequestFailed } from '../google/apps.js';
import { asked, headersOf, Message, MessageList, type Google } from '../google/tools.js';
import { canFollow, type Found } from './event.js';

const PAGE = 50;
const HEADERS = ['From', 'To', 'Cc', 'Date', 'Subject'];

/** Without a time, nobody can tell whether a message came before the trigger. So a message without one stops the read, and the next read asks again. */
const DatedMessage = Message.extend({ internalDate: z.union([z.string().regex(/^-?\d+$/), z.number()]).transform(Number).pipe(z.int()) });
const Profile = z.object({ historyId: z.string() });
const History = z.object({
  history: z.array(z.object({ id: z.string(), messagesAdded: z.array(z.object({ message: z.object({ id: z.string() }) })).default([]) })).default([]),
  historyId: z.string(),
  nextPageToken: z.string().optional(),
});

/** Without a `historyId`, the new mail is found by its time. That is how a trigger starts. */
export const GmailCursor = z.object({ floor: z.string(), historyId: z.string().nullable(), readAt: z.string() });
export type GmailCursor = z.infer<typeof GmailCursor>;
export type GmailPayload = { id: string; threadId: string; sender: string; from: string; to: string; cc: string; date: string; subject: string; snippet: string; labels: string[] };

const isMissing = (error: unknown) => error instanceof GoogleRequestFailed && error.status === 404;
const addressIn = (from: string) => (/<([^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

const newestHistory = async (google: Google) => (await asked(Profile, google({ api: 'gmail', path: '/users/me/profile' }))).historyId;

type Part = { ids: string[]; historyId: string; isLast: boolean };

/** Gmail searches by whole seconds, so this finds a little too much. */
async function messagesSince(google: Google, readAt: string): Promise<Part> {
  const historyId = await newestHistory(google);
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const query = { q: `in:inbox after:${Math.floor(Date.parse(readAt) / 1000) - 1}`, maxResults: PAGE, ...(pageToken !== undefined && { pageToken }) };
    const page = await asked(MessageList, google({ api: 'gmail', path: '/users/me/messages', query }));
    ids.push(...page.messages.map(({ id }) => id));
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return { ids: ids.reverse(), historyId, isLast: true };
}

/** Google keeps the history of a mailbox for about a week. After that, the new mail is found by its time. */
async function newMessages(google: Google, { historyId, readAt }: GmailCursor): Promise<Part> {
  if (historyId === null) return messagesSince(google, readAt);
  try {
    let pageToken: string | undefined;
    for (;;) {
      const query = { startHistoryId: historyId, historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: PAGE, ...(pageToken !== undefined && { pageToken }) };
      const page = await asked(History, google({ api: 'gmail', path: '/users/me/history', query }));
      const ids = page.history.flatMap(({ messagesAdded }) => messagesAdded.map(({ message }) => message.id));
      const last = page.history.at(-1)?.id;
      if (page.nextPageToken === undefined) return { ids, historyId: page.historyId, isLast: true };
      // The next read goes on after this page. A page without any history gives no place to go on from.
      if (last !== undefined) return { ids, historyId: last, isLast: false };
      pageToken = page.nextPageToken;
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
    return messagesSince(google, readAt);
  }
}

async function read(google: Google, id: string, floor: string): Promise<Found[]> {
  try {
    const message = await asked(DatedMessage, google({ api: 'gmail', path: `/users/me/messages/${encodeURIComponent(id)}`, query: { format: 'metadata', metadataHeaders: HEADERS } }));
    if (!canFollow(message.internalDate, Date.parse(floor))) return [];
    const { From: from = '', To: to = '', Cc: cc = '', Date: date = '', Subject: subject = '' } = headersOf(message);
    return [{ type: 'message', dedupeKey: `gmail:${id}`, payload: { id, threadId: message.threadId, sender: addressIn(from), from, to, cc, date, subject, snippet: message.snippet ?? '', labels: message.labelIds ?? [] } satisfies GmailPayload }];
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

export async function pollGmail(google: Google, cursor: GmailCursor, now: Date): Promise<{ found: Found[]; cursor: GmailCursor }> {
  const { ids, historyId, isLast } = await newMessages(google, cursor);
  const found: Found[] = [];
  for (const id of new Set(ids)) found.push(...(await read(google, id, cursor.floor)));
  return { found, cursor: { floor: cursor.floor, historyId, readAt: isLast ? now.toISOString() : cursor.readAt } };
}
