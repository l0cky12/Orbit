import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { isUnsupported, problemText } from '../../api/client';
import type { Routine } from '../../api/schema';
import { nextRunText, scheduleText } from '../../lib/when';
import { RoutineEditor } from '../../routines/RoutineEditor';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

function RoutineCard({ routine }: { routine: Routine }) {
  const router = useRouter();
  const client = useClient();
  const [isStarting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async () => {
    setStarting(true);
    setProblem(null);
    try {
      const { sessionId } = await client.runRoutine(routine.id);
      haptics.good();
      router.push({ pathname: '/chat/[id]', params: { id: sessionId } });
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
    }
    setStarting(false);
  };

  return (
    <Card>
      <Row
        icon="clock"
        title={routine.title}
        detail={`${scheduleText(routine.schedule)}\n${nextRunText(routine)}`}
        onPress={() => router.push({ pathname: '/routine/[id]', params: { id: routine.id } })}
      />
      <View style={styles.actions}>
        <Button label="Run now" icon="play.fill" kind="soft" isBusy={isStarting} onPress={() => void run()} style={styles.run} />
        {routine.paused && <Chip text="Paused" />}
      </View>
      {problem && (
        <Label variant="small" color="danger">
          {problem}
        </Label>
      )}
    </Card>
  );
}

export default function Routines() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.routines, 10_000);
  const { data, error, reload } = resource;
  const isTooOld = isUnsupported(error);
  const [isAdding, setAdding] = useState(false);
  const openNew = ({ id }: Routine) => {
    setAdding(false);
    router.push({ pathname: '/routine/[id]', params: { id } });
  };

  return (
    <Screen title="Routines" lead={<BackButton fallback="/" />} resource={resource} action={data && !isTooOld && <IconButton icon="plus" label="New routine" onPress={() => setAdding(true)} />}>
      {isTooOld && <Notice icon="arrow.down.circle" title="Update Skydocked to use routines" text="The version on your computer does not have routines yet. Chats still work." />}
      {error && !isTooOld ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {!!error && data && <Label color="warn">Routine schedules may be stale.</Label>}
      {data?.length === 0 && <Notice icon="clock" title="No routines yet" text="A routine is a task that Skydocked does on a schedule. Tap + to make one." />}
      {data?.map((routine) => <RoutineCard key={routine.id} routine={routine} />)}
      {isAdding && <RoutineEditor routine={null} onClose={() => setAdding(false)} onSaved={openNew} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  run: { minHeight: 44 },
});
