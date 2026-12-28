import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { problemText } from '../../api/client';
import { canCreate, toggled } from '../../rooms/new-room';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

export default function NewRoom() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.agents);
  const { data: agents, error, reload } = resource;
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [isCreating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const create = async () => {
    setCreating(true);
    setProblem(null);
    try {
      const room = await client.createRoom(title.trim(), [...picked]);
      haptics.good();
      router.replace({ pathname: '/room/[id]', params: { id: room.id } });
    } catch (failure) {
      haptics.bad();
      setProblem(problemText(failure));
      setCreating(false);
    }
  };

  return (
    <Screen title="New room" resource={resource} lead={<BackButton fallback="/" />}>
      {error && !agents ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {agents && agents.length < 2 && <Notice icon="person.3" title="A room needs two Bots" text="Add another Bot in Skydocked on your computer first." />}
      {agents && agents.length >= 2 && (
        <>
          <Field testID="room-title" label="Title" placeholder="Plan the trip" value={title} onChangeText={setTitle} editable={!isCreating} maxLength={200} />
          <Label color="textSoft">Pick at least two Bots. The first one you pick is the lead. It gets the messages that name nobody.</Label>
          <Card>
            {agents.map(({ id, name }) => {
              const place = picked.indexOf(id);
              return (
                <Row
                  key={id}
                  icon="person"
                  title={name}
                  isPicked={place >= 0}
                  end={place === 0 ? <Chip text="Lead" tone="accent" /> : undefined}
                  onPress={() => setPicked(toggled(picked, id))}
                />
              );
            })}
          </Card>
          {problem && (
            <Label variant="small" color="danger" accessibilityRole="alert">
              {problem}
            </Label>
          )}
          <Button label="Create room" style={styles.create} disabled={!canCreate(title, picked)} isBusy={isCreating} onPress={() => void create()} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({ create: { marginTop: 4 } });
