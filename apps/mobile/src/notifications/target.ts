import type { NotificationsApi } from './api';

/** The id of the chat to open. */
export async function findChat(api: Pick<NotificationsApi, 'bot' | 'card'>, kind: 'bot' | 'card', id: string): Promise<string> {
  const { sessionId } = await (kind === 'card' ? api.card(id) : api.bot(id));
  return sessionId;
}
