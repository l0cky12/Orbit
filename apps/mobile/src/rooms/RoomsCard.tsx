import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Chip, Row } from '../ui/Row';
import { chipOf, previewOf } from './room';

const REFRESH_MS = 10_000;

/** Rooms above the chats. It shows nothing when Orbit on the computer has no rooms, or has fewer than two Bots to put in one. */
export function RoomsCard() {
  const router = useRouter();
  const client = useClient();
  const load = useCallback(async () => {
    const [rooms, agents] = await Promise.all([client.rooms(), client.agents()]);
    return { rooms, canCreate: agents.length >= 2 };
  }, [client]);
  const { data } = useResource(load, REFRESH_MS);
  if (!data || (data.rooms.length === 0 && !data.canCreate)) return null;
  return (
    <Card>
      <Label variant="small" color="textSoft" accessibilityRole="header">
        Rooms
      </Label>
      {data.rooms.map(({ id, title, members, lastMessage }) => {
        const chip = chipOf({ members });
        return (
          <Row
            key={id}
            icon="person.3"
            title={title}
            detail={lastMessage ? `${lastMessage.authorName}: ${previewOf(lastMessage.text)}` : `${members.map(({ name }) => name).join(', ')}`}
            end={chip ? <Chip text={chip.text} tone={chip.tone} /> : undefined}
            onPress={() => router.push({ pathname: '/room/[id]', params: { id } })}
          />
        );
      })}
      {data.canCreate && <Row icon="plus" title="New room" onPress={() => router.push('/room/new')} />}
    </Card>
  );
}
