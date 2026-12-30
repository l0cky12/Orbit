import { DaemonError, type DaemonClient } from '../api/client';
import type { AgentEvent, Session } from '../api/schema';
import { itemsOf } from './events';
import type { Conversation } from './items';

type Source = Pick<DaemonClient, 'events'>;

/** agentd has no Bots, so each chat is a conversation of its own, with the chat's id and title. */
export const nameOf = ({ title }: Pick<Session, 'title'>): string => title || 'Untitled chat';

export async function readConversation(client: Source, session: Pick<Session, 'id' | 'title' | 'lastSeq'>): Promise<Conversation> {
  const events: AgentEvent[] = [];
  let after = 0;
  while (after < session.lastSeq) {
    const page = await client.events(session.id, after);
    const last = page.at(-1)?.seq ?? 0;
    if (last <= after) throw new DaemonError('malformed', `Incomplete history for “${nameOf(session)}”. The backup stopped at event ${after} before ${session.lastSeq}.`);
    events.push(...page);
    after = last;
  }
  return { bot: { id: session.id, name: nameOf(session) }, items: itemsOf(events) };
}

export async function readConversations(client: Source, sessions: readonly Session[], onRead: (count: number) => void): Promise<Conversation[]> {
  const conversations: Conversation[] = [];
  for (const session of sessions) {
    conversations.push(await readConversation(client, session));
    onRead(conversations.length);
  }
  return conversations;
}
