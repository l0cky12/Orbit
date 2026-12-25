import { z } from 'zod';
import { DaemonError, type DaemonClient } from '../api/client';
import type { Selection } from '../api/schema';
import type { Chat, Chats, ChatState } from '../state/chat';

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
type Deps = { inbox: Inbox; client: Client; findBot: (id: string) => Promise<string>; chats: Chats; selection: Selection | null; patienceMs?: number };

/** `waiting` names a chat that cannot take the message yet. The request stays in the inbox until it can. */
export type Emptied = { sent: string | null; waiting: string | null };

/** This request can never be sent, so it leaves the inbox. After any other error it stays for the next try. */
export class InboxProblem extends Error {}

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
    .catch(orProblem(({ problem, status }) => problem === 'rejected' && status !== 502, ({ message }) => `Orbit refused the image. ${message}`));
  return `Attached file: ${path} (image/jpeg, ${kilobytes(bytes)})`;
}

function reached(chat: Chat, isDone: (state: ChatState) => boolean, patienceMs: number): Promise<ChatState> {
  return new Promise((resolve) => {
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

/** False when the chat cannot take a message now. The chat has to load first, because its last turn decides the model. */
async function send(chat: Chat, write: () => Promise<string>, patienceMs: number): Promise<boolean> {
  chat.resume();
  try {
    const { phase, problem, transcript } = await reached(chat, (state) => state.phase !== 'loading' || state.problem !== null, patienceMs);
    if (phase !== 'new' && phase !== 'ready') throw new DaemonError('unreachable', problem ?? 'The chat did not load.');
    if (transcript.turnId !== null) return false;
    await chat.send(await write());
    await reached(chat, ({ outgoing }) => outgoing === null || outgoing.problem !== null, patienceMs);
    return true;
  } finally {
    chat.pause();
  }
}

export async function emptyInbox({ inbox, client, findBot, chats, selection, patienceMs = PATIENCE_MS }: Deps): Promise<Emptied> {
  const emptied: Emptied = { sent: null, waiting: null };
  for (const name of inbox.names()) {
    try {
      const request = parseRequest(await inbox.read(name));
      if (!request) {
        inbox.remove(name);
        continue;
      }
      const { botId, image } = request;
      const sessionId = botId ? await findBot(botId).catch(orProblem(({ status }) => status === 404, () => 'Orbit no longer has this Bot. Choose another one in the shortcut.')) : null;
      const chat = chats.open({ client, sessionId, selection });
      const write = async () => {
        const line = image ? [await upload(client, inbox, image)] : [];
        /* It leaves the inbox before it is sent. The chat keeps a message that did not arrive, and nothing may send a prompt twice. */
        inbox.remove(name);
        return [request.text.trim() || IMAGE_ONLY, ...line].join('\n\n');
      };
      /* A chat with an unsent message can be the one on the screen, so this must not pause it. */
      const isSent = chat.store.get().outgoing === null && (await send(chat, write, patienceMs));
      emptied[isSent ? 'sent' : 'waiting'] = chat.store.get().sessionId ?? 'new';
    } catch (error) {
      if (error instanceof InboxProblem) inbox.remove(name);
      throw error;
    }
  }
  return emptied;
}
