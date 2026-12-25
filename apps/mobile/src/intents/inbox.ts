import { z } from 'zod';
import { DaemonError, type DaemonClient } from '../api/client';
import type { Bot } from '../notifications/api';
import type { Selection } from '../api/schema';
import type { Chat, Chats, ChatState } from '../state/chat';

/** What native/ios/Intents/OrbitInbox.swift writes for each request from Siri, Shortcuts or the share sheet. */
const Request = z.object({ text: z.string(), botId: z.string().nullish(), image: z.string().nullish() });
export type Request = z.infer<typeof Request>;
export type Inbox = {
  names(): string[];
  read(name: string): Promise<string>;
  image(name: string): Promise<{ data: string; bytes: number }>;
  remove(name: string): void;
};
type Client = Parameters<Chats['open']>[0]['client'] & Pick<DaemonClient, 'request'>;
type Deps = { inbox: Inbox; client: Client; bots: () => Promise<Bot[]>; chats: Chats; selection: Selection | null };

export class InboxProblem extends Error {}

const IMAGE_ONLY = 'I am sharing this image with you.';
const UPLOAD_MS = 60_000;
const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000))} KB`;

export function parseRequest(text: string): Request | null {
  try {
    const request = Request.parse(JSON.parse(text));
    return request.text.trim() || request.image ? request : null;
  } catch {
    return null;
  }
}

/** The line format is in src/attachments.ts of agentd, which shows the image to the model. */
async function upload(client: Client, inbox: Inbox, name: string, image: string): Promise<string> {
  const { data, bytes } = await inbox.image(image);
  try {
    const { path } = await client.request('/v1/attachments', z.object({ path: z.string() }), { method: 'POST', body: { name: 'shared.jpg', data }, timeoutMs: UPLOAD_MS });
    return `Attached file: ${path} (image/jpeg, ${kilobytes(bytes)})`;
  } catch (error) {
    if (!(error instanceof DaemonError) || error.problem !== 'rejected') throw error;
    inbox.remove(name);
    throw new InboxProblem(`Orbit refused the image. ${error.message}`);
  }
}

/** Waits for the events of the chat, because the last turn decides the model, and a running turn takes no new message. */
async function loaded(chat: Chat): Promise<ChatState> {
  chat.resume();
  return new Promise((resolve) => {
    const check = () => {
      const state = chat.store.get();
      if (state.phase === 'loading' && state.problem === null) return;
      stop();
      resolve(state);
    };
    const stop = chat.store.subscribe(check);
    check();
  });
}

/**
 * Sends each request and names the chat of the last one. `draft` is text for the message field of a chat that cannot take a message now.
 * A request leaves the inbox before its message is sent, because the chat keeps a message that did not arrive, and nothing may send a prompt twice.
 */
export async function emptyInbox({ inbox, client, bots, chats, selection }: Deps): Promise<{ id: string; draft: string } | null> {
  let opened: { id: string; draft: string } | null = null;
  for (const name of inbox.names()) {
    const request = parseRequest(await inbox.read(name));
    if (!request) {
      inbox.remove(name);
      continue;
    }
    const { botId, image } = request;
    const bot = botId ? (await bots()).find(({ id }) => id === botId) : undefined;
    if (botId && !bot) {
      inbox.remove(name);
      throw new InboxProblem('Orbit no longer has this Bot. Choose another one in the shortcut.');
    }
    const chat = chats.open({ client, sessionId: bot?.sessionId ?? null, selection });
    try {
      const { phase, problem, outgoing, transcript } = await loaded(chat);
      if (phase !== 'new' && phase !== 'ready') throw new InboxProblem(`${problem ?? 'The chat did not load.'} Orbit tries again when you open the app.`);
      const line = image ? await upload(client, inbox, name, image) : null;
      const text = [request.text.trim() || IMAGE_ONLY, ...(line ? [line] : [])].join('\n\n');
      inbox.remove(name);
      const canSend = outgoing === null && transcript.turnId === null;
      if (canSend) await chat.send(text);
      opened = { id: chat.store.get().sessionId ?? 'new', draft: canSend ? '' : text };
    } finally {
      chat.pause();
    }
  }
  return opened;
}
