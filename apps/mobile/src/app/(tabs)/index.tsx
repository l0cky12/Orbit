import { useRouter } from 'expo-router';
import type { Session } from '../../api/schema';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Chip, Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

const REFRESH_MS = 10_000;

function StatusChip({ status }: { status: Session['status'] }) {
  if (status === 'waiting_approval') return <Chip text="Needs you" tone="warn" />;
  return status === 'running' ? <Chip text="Working" tone="accent" /> : undefined;
}

export default function Chats() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.sessions, REFRESH_MS);
  const { data, error, reload } = resource;
  const sessions = data && [...data].sort((one, other) => other.lastSeq - one.lastSeq);
  const open = (id: string) => router.push({ pathname: '/chat/[id]', params: { id } });

  return (
    <Screen title="Chats" resource={resource} action={<IconButton icon="square.and.pencil" label="New chat" onPress={() => open('new')} />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {sessions?.length === 0 && (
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
              end={status === 'idle' ? undefined : <StatusChip status={status} />}
              onPress={() => open(id)}
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}
