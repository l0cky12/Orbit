import { useRouter } from 'expo-router';
import { useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Chip, Row } from '../ui/Row';
import { chipOf, previewOf } from './room';

const REFRESH_MS = 10_000;

/** Rooms above the chats. It shows nothing when Skydocked on the computer has no rooms, or has fewer than two Bots to put in one. */
export function RoomsCard({ canCreate }: { canCreate: boolean }) {
  const router = useRouter();
  const client = useClient();
  const { data: rooms } = useResource(client.rooms, REFRESH_MS);
  if (!rooms || (rooms.length === 0 && !canCreate)) return null;
  return (
    <Card>
      <Label variant="small" color="textSoft" accessibilityRole="header">
        Rooms
      </Label>
      {rooms.map((room) => {
        const { id, title, members, lastMessage } = room;
        const chip = chipOf(room);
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
      {canCreate && <Row icon="plus" title="New room" onPress={() => router.push('/room/new')} />}
    </Card>
  );
}
