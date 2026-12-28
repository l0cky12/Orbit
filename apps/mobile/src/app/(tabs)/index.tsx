import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import type { Session } from '../../api/schema';
import { DecisionInbox } from '../../decisions/DecisionInbox';
import { RoomsCard } from '../../rooms/RoomsCard';
import { connection, useClient } from '../../state/app';
import { titleFrom } from '../../state/chat';
import { NEW_CHAT } from '../../state/connection';
import { useResource } from '../../state/use-resource';
import { useStore } from '../../state/use-store';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { OfflineBanner } from '../../ui/OfflineBanner';
import { Chip, Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

const REFRESH_MS = 10_000;
const NOT_SENT = <Chip text="Not sent" tone="danger" />;
const DRAFT = <Chip text="Draft" tone="warn" />;

function chipFor(status: Session['status'], isUnsent: boolean, hasDraft = false) {
  if (isUnsent) return NOT_SENT;
  if (hasDraft) return DRAFT;
  if (status === 'waiting_approval') return <Chip text="Needs you" tone="warn" />;
  return status === 'running' ? <Chip text="Working" tone="accent" /> : undefined;
}

export default function Chats() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.sessions, REFRESH_MS);
  const { data, error, reload } = resource;
  const agents = useResource(client.agents, REFRESH_MS);
  const bots = client.account ? agents.data ?? [] : [];
  const botChats = new Set(bots.map((bot) => bot.sessionId));
  const { reach } = useStore(connection.store);
  const { byChat } = useStore(connection.unsent.store);
  const { byChat: drafts } = useStore(connection.drafts.store);
  const sessions = data?.filter(({ id }) => !botChats.has(id)).sort((one, other) => other.lastSeq - one.lastSeq);
  const unsentNewChat = byChat[NEW_CHAT] ?? drafts[NEW_CHAT];
  const open = (id: string) => router.push({ pathname: '/chat/[id]', params: { id } });

  const wasOffline = useRef(false);
  useEffect(() => {
    if (reach.status === 'online' && wasOffline.current) void reload();
    wasOffline.current = reach.status === 'offline';
  }, [reach.status, reload]);

  return (
    <Screen title="Chats" resource={resource} action={<IconButton icon="square.and.pencil" label="New chat" onPress={() => open('new')} />}>
      {reach.status === 'offline' && <OfflineBanner reach={reach} onRetry={connection.reconnect} />}
      {error && reach.status === 'online' ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {client.account && agents.error && !error && reach.status === 'online' ? <Trouble error={agents.error} onRetry={() => void agents.reload()} /> : null}
      <DecisionInbox />
      {unsentNewChat && (
        <Card>
          <Row icon="bubble.left" title={titleFrom(unsentNewChat.text) || 'New chat'} end={NEW_CHAT in byChat ? NOT_SENT : DRAFT} onPress={() => open('new')} />
        </Card>
      )}
      {bots.length > 0 && (
        <Card>
          <Label variant="small" color="textSoft" accessibilityRole="header">Bots</Label>
          {bots.map(({ id, name, sessionId }) => (
            <Row
              key={id}
              icon="bubble.left"
              title={name}
              end={chipFor(data?.find((session) => session.id === sessionId)?.status ?? 'idle', sessionId in byChat, sessionId in drafts)}
              onPress={() => open(sessionId)}
            />
          ))}
        </Card>
      )}
      <Button label="Goals" kind="soft" onPress={() => router.push("/goals")} />
      <RoomsCard canCreate={(agents.data?.length ?? 0) >= 2} />
      {sessions?.length === 0 && bots.length === 0 && !unsentNewChat && (
        <Notice icon="bubble.left.and.bubble.right" title="No chats yet" text="Ask Skydocked something and follow along here.">
          <Button label="New chat" icon="square.and.pencil" onPress={() => open('new')} />
        </Notice>
      )}
      {sessions && sessions.length > 0 && (
        <Card>
          {sessions.map(({ id, title, origin, status }) => (
            <Row
              key={id}
              icon={origin.kind === 'chat' ? 'bubble.left' : 'clock'}
              title={title || 'Untitled chat'}
              end={chipFor(status, id in byChat, id in drafts)}
              onPress={() => open(id)}
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}
