import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import type { Session } from '../../api/schema';
import { RoomsCard } from '../../rooms/RoomsCard';
import { connection, useClient } from '../../state/app';
import { titleFrom } from '../../state/chat';
import { NEW_CHAT } from '../../state/connection';
import { useResource } from '../../state/use-resource';
import { useStore } from '../../state/use-store';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { OfflineBanner } from '../../ui/OfflineBanner';
import { Chip, Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

const REFRESH_MS = 10_000;
const NOT_SENT = <Chip text="Not sent" tone="danger" />;

function chipFor(status: Session['status'], isUnsent: boolean) {
  if (isUnsent) return NOT_SENT;
  if (status === 'waiting_approval') return <Chip text="Needs you" tone="warn" />;
  return status === 'running' ? <Chip text="Working" tone="accent" /> : undefined;
}

export default function Chats() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.sessions, REFRESH_MS);
  const { data, error, reload } = resource;
  const { reach } = useStore(connection.store);
  const { byChat } = useStore(connection.unsent.store);
  const sessions = data && [...data].sort((one, other) => other.lastSeq - one.lastSeq);
  const unsentNewChat = byChat[NEW_CHAT];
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
      {unsentNewChat && (
        <Card>
          <Row icon="bubble.left" title={titleFrom(unsentNewChat.text) || 'New chat'} end={NOT_SENT} onPress={() => open('new')} />
        </Card>
      )}
      <RoomsCard />
      {sessions?.length === 0 && !unsentNewChat && (
        <Notice icon="bubble.left.and.bubble.right" title="No chats yet" text="Ask Orbit something. It works on your computer, and you can follow along here.">
          <Button label="New chat" icon="square.and.pencil" onPress={() => open('new')} />
        </Notice>
      )}
      {sessions && sessions.length > 0 && (
        <Card>
          {sessions.map(({ id, title, origin, status }) => (
            <Row
              key={id}
              icon={origin.kind === 'cron' ? 'clock' : 'bubble.left'}
              title={title || 'Untitled chat'}
              end={chipFor(status, id in byChat)}
              onPress={() => open(id)}
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}
