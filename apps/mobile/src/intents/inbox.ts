import { z } from 'zod';
import { DaemonError, type DaemonClient } from '../api/client';
import type { Selection } from '../api/schema';
import type { Chat, Chats, ChatState } from '../state/chat';
import { NEW_CHAT } from '../state/connection';

/** What native/ios/Intents/OrbitInbox.swift writes for each request from Siri, Shortcuts or the share sheet. */
const Request = z.object({ text: z.string(), botId: z.string().nullish(), image: z.string().nullish() });
type Request = z.infer<typeof Request>;
export type Inbox = {
  names(): string[];
  read(name: string): Promise<string>;
  image(name: string): Promise<{ data: string; bytes: number }>;
  remove(name: string): void;
};
type Client = Parameters<Chats['open']>[0]['client'] & Pick<DaemonClient, 'request'>;
type Deps = { deferred?: ReadonlySet<string>; inbox: Inbox; client: Client; findBot: (id: string) => Promise<string>; chats: Chats; isUnsent: (chat: string) => boolean; selection: Selection | null; patienceMs?: number };

/** `waiting` names a chat that cannot take the message yet. The request stays in the inbox until it can. */
export type Emptied = { sent: string | null; waiting: string | null };

/** A rejected upload stays available until the user explicitly discards it. */
export class InboxProblem extends Error {
  constructor(message: string, readonly file?: string) {
    super(message);
  }
}

const IMAGE_ONLY = 'I am sharing this image with you.';
const UPLOAD_MS = 60_000;
const PATIENCE_MS = 15_000;
const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000))} KB`;

function parseRequest(text: string): Request | null {
  try {
    const request = Request.parse(JSON.parse(text));
    return request.text.trim() || request.image ? request : null;
  } catch {
    return null;
  }
}

const orProblem = (status: (error: DaemonError) => boolean, describe: (error: DaemonError) => string) => (error: unknown) => {
  if (error instanceof DaemonError && status(error)) throw new InboxProblem(describe(error));
  throw error;
};

/** The line format is in src/attachments.ts of agentd, which shows the image to the model. */
async function upload(client: Client, inbox: Inbox, image: string): Promise<string> {
  const { data, bytes } = await inbox.image(image);
  const { path } = await client
    .request('/v1/attachments', z.object({ path: z.string() }), { method: 'POST', body: { name: 'shared.jpg', data }, timeoutMs: UPLOAD_MS })
    .catch(orProblem(({ problem, status }) => problem === 'rejected' && status !== undefined && status >= 400 && status < 500 && ![408, 425, 429].includes(status), ({ message }) => `Skydocked refused the image. ${message}`));
  return `Attached file: ${path} (image/jpeg, ${kilobytes(bytes)})`;
}

function loaded(chat: Chat, patienceMs: number): Promise<ChatState> {
  return new Promise((resolve) => {
    const isDone = ({ phase, problem }: ChatState) => phase !== 'loading' || problem !== null;
    const finish = () => {
      clearTimeout(timer);
      stop();
      resolve(chat.store.get());
    };
    const timer = setTimeout(finish, patienceMs);
    const stop = chat.store.subscribe(() => isDone(chat.store.get()) && finish());
    if (isDone(chat.store.get())) finish();
  });
}

const canTake = ({ outgoing, transcript }: ChatState) => outgoing === null && transcript.turnId === null;

export async function emptyInbox({ deferred, inbox, client, findBot, chats, isUnsent, selection, patienceMs = PATIENCE_MS }: Deps): Promise<Emptied> {
  /** Null when the chat has a message that did not arrive. One that the computer accepted only waits to be seen in the stream, which nobody may be reading. */
  function openChat(sessionId: string | null): Chat | null {
    const chat = chats.open({ client, sessionId, selection });
    if (chat.store.get().outgoing === null) return chat;
    if (isUnsent(sessionId ?? NEW_CHAT)) return null;
    chat.discard();
    return chats.open({ client, sessionId, selection });
  }

  /** Returns the chat that got the message, or null when it cannot take one now. The chat has to load first, because its last turn decides the model. */
  async function send(name: string, { text, image }: Request, sessionId: string | null): Promise<string | null> {
    const turnId = 'inbox-' + name.replace(/\.json$/, '');
    // A crash after saving the outbox but before unlinking the file leaves two copies.
    const accepted = await chats.accepted(turnId);
    if (accepted !== undefined) {
      inbox.remove(name);
      return accepted;
    }
    const chat = openChat(sessionId);
    if (!chat) return null;
    chat.resume();
    try {
      const { phase, problem } = await loaded(chat, patienceMs);
      if (phase !== 'new' && phase !== 'ready') throw new DaemonError('unreachable', problem ?? 'The chat did not load.');
      if (!canTake(chat.store.get())) return null;
      const line = image ? [await upload(client, inbox, image)] : [];
      if (!canTake(chat.store.get())) return null;
      let handedOff = false;
      await chat.sendFromInbox([text.trim() || IMAGE_ONLY, ...line].join('\n\n'), turnId, () => {
        inbox.remove(name);
        handedOff = true;
      });
      if (!handedOff) return null;
      const { outgoing } = chat.store.get();
      if (outgoing?.turnId === turnId && outgoing.problem === null) chat.discard();
      return chat.store.get().sessionId ?? NEW_CHAT;
    } finally {
      chat.pause();
    }
  }

  const emptied: Emptied = { sent: null, waiting: null };
  for (const name of inbox.names()) {
    if (deferred?.has(name)) continue;
    try {
      const request = parseRequest(await inbox.read(name));
      if (!request) {
        inbox.remove(name);
        continue;
      }
      const { botId } = request;
      const sessionId = botId ? await findBot(botId).catch(orProblem(({ status }) => status === 404, () => 'Skydocked no longer has this Bot. Choose another one in the shortcut.')) : null;
      const sentTo = await send(name, request, sessionId).catch((error: unknown) => {
        if (error instanceof InboxProblem) throw new InboxProblem(error.message, name);
        throw error;
      });
      if (sentTo === null) emptied.waiting = sessionId ?? NEW_CHAT;
      else emptied.sent = sentTo;
    } catch (error) {
      if (error instanceof InboxProblem && !error.file) inbox.remove(name);
      throw error;
    }
  }
  return emptied;
}
