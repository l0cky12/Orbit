import type { DaemonClient } from '../api/client';
import { DaemonError } from '../api/client';
import type { NotificationsApi } from './api';

type Source = Pick<NotificationsApi, 'bots' | 'card'> & Pick<DaemonClient, 'session'>;

/** The id of the chat to open. The list of Bots covers the latest chats only, so an older chat is looked up by its own id. */
export async function findChat(source: Source, kind: string, id: string): Promise<string> {
  if (kind === 'card') return (await source.card(id)).sessionId;
  if (kind !== 'bot') throw new DaemonError('rejected', 'Orbit does not know this kind of link.', 404);
  const bot = (await source.bots()).find((candidate) => candidate.id === id);
  return bot ? bot.sessionId : (await source.session(id)).id;
}
