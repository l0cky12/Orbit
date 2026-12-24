import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { DaemonError, problemText } from '../../api/client';
import type { Routine } from '../../api/schema';
import { relativeTime, scheduleText } from '../../lib/when';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button } from '../../ui/Button';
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
  const next = routine.nextRunAt ? `Next run ${relativeTime(Date.parse(routine.nextRunAt))}` : 'No next run';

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
        detail={`${scheduleText(routine.schedule)}\n${routine.paused ? 'Paused' : next}`}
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
  const client = useClient();
  const resource = useResource(client.routines);
  const { data, error, reload } = resource;
  const isTooOld = error instanceof DaemonError && error.problem === 'unsupported';

  return (
    <Screen title="Routines" resource={resource}>
      {isTooOld && <Notice icon="arrow.down.circle" title="Update Orbit to use routines" text="The version on your computer does not have routines yet. Chats still work." />}
      {error && !isTooOld ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data?.length === 0 && <Notice icon="clock" title="No routines yet" text="Make a routine in Orbit on your computer. Then you can start it and follow it from here." />}
      {data?.map((routine) => <RoutineCard key={routine.id} routine={routine} />)}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  run: { minHeight: 44 },
});
