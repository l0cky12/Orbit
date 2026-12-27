import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';
import { problemText } from '../../api/client';
import type { Routine, Run } from '../../api/schema';
import { relativeTime, routineControls, scheduleText } from '../../lib/when';
import { RoutineEditor } from '../../routines/RoutineEditor';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { useTheme } from '../../ui/theme';

const REFRESH_MS = 5_000;
const STARTED: Record<Run['trigger'], string> = { manual: 'Started by you', schedule: 'On schedule', event: 'Started by an event' };
const OUTCOMES = {
  running: ['Working', 'accent'],
  waiting_approval: ['Needs you', 'warn'],
  completed: ['Done', 'good'],
  stopped: ['Stopped', 'quiet'],
  failed: ['Failed', 'danger'],
} as const satisfies Record<Run['outcome'], readonly [string, string]>;

export default function RoutineScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const client = useClient();
  const theme = useTheme();
  const load = useCallback(async () => {
    const [routine, runs] = await Promise.all([client.routine(id), client.runs(id)]);
    return { routine, runs };
  }, [client, id]);
  const resource = useResource(load, REFRESH_MS);
  const { data, error, reload, replace } = resource;
  const controls = data && routineControls(data.routine, !!client.account);
  const last = data?.runs[0];
  const [busy, setBusy] = useState<'run' | 'pause' | 'delete' | null>(null);
  const [isEditing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const act = async (what: 'run' | 'pause', work: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    try {
      await work();
      haptics.good();
      await reload();
    } catch (failure) {
      haptics.bad();
      setProblem(problemText(failure));
    }
    setBusy(null);
  };
  const openRun = (sessionId: string) => router.push({ pathname: '/chat/[id]', params: { id: sessionId } });
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/routines'));

  const remove = async (updatedAt?: string) => {
    setBusy('delete');
    try {
      await client.removeRoutine(id, updatedAt);
      haptics.good();
      if (navigation.isFocused()) leave();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(failure));
      setBusy(null);
    }
  };
  const confirmRemove = ({ title, updatedAt }: Routine) =>
    Alert.alert(`Delete ${title}?`, 'This stops the run that is working now and deletes the list of runs. You cannot undo this.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove(updatedAt) },
    ]);

  return (
    <Screen
      title={data?.routine.title ?? 'Routine'}
      resource={resource}
      lead={<IconButton icon="chevron.left" label="Back" onPress={leave} />}
      action={data && <IconButton icon="pencil" label="Edit routine" disabled={busy !== null} onPress={() => setEditing(true)} />}
    >
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (
        <>
          <Card style={styles.card}>
            <View style={styles.line}>
              <View style={styles.grow}>
                <Label variant="strong">{scheduleText(data.routine.schedule)}</Label>
                <Label variant="small" color="textSoft">
                  {controls?.status}
                </Label>
              </View>
              {controls?.canToggle && <Switch
                accessibilityLabel="Run automatic checks"
                value={!data.routine.paused}
                disabled={busy !== null}
                trackColor={{ true: theme.accentFill }}
                onValueChange={(isOn) => void act('pause', () => client.pauseRoutine(id, !isOn, data.routine.updatedAt))}
              />}
            </View>
            <Label variant="small" color="textSoft">{last ? `Last check ${relativeTime(Date.parse(last.startedAt))}` : 'No checks yet'}</Label>
            {data.routine.changeAlerts && <View>
              <Label variant="small" color="textSoft">Comparison value</Label>
              <Label selectable>{data.routine.comparisonValue ?? 'Waiting for a successful reply'}</Label>
            </View>}
            {controls?.canToggle && <Label variant="small" color="textSoft">Pausing stops scheduled and event-triggered checks. Run now and pending decisions stay available.</Label>}
            <Label color="textSoft" selectable>
              {data.routine.prompt}
            </Label>
            <Button label="Track goal" kind="soft" onPress={() => router.push({ pathname: "/goals", params: { sourceKind: "routine", sourceId: id } })} />
            <Button label="Run now" icon="play.fill" isBusy={busy === 'run'} disabled={busy !== null} onPress={() => void act('run', () => client.runRoutine(id))} />
            {problem && (
              <Label variant="small" color="danger">
                {problem}
              </Label>
            )}
          </Card>
          <Card>
            <Label variant="strong">Runs</Label>
            {data.runs.length === 0 && <Label color="textSoft">This routine has not run yet.</Label>}
            {data.runs.map(({ id: runId, sessionId, startedAt, trigger, outcome, reason }) => {
              const [text, tone] = OUTCOMES[outcome];
              return (
                <Row
                  key={runId}
                  title={relativeTime(Date.parse(startedAt))}
                  detail={reason || STARTED[trigger]}
                  end={<Chip text={text} tone={tone} />}
                  onPress={() => openRun(sessionId)}
                />
              );
            })}
          </Card>
          <Button label="Delete routine" icon="trash" kind="danger" isBusy={busy === 'delete'} disabled={busy !== null} onPress={() => confirmRemove(data.routine)} />
          {isEditing && (
            <RoutineEditor
              routine={data.routine}
              onClose={() => setEditing(false)}
              onSaved={(routine) => {
                setEditing(false);
                replace({ ...data, routine });
              }}
            />
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: 16 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
});
