import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { problemText } from '../../api/client';
import type { Run } from '../../api/schema';
import { relativeTime, scheduleText } from '../../lib/when';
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
  const client = useClient();
  const theme = useTheme();
  const load = useCallback(async () => {
    const [routine, runs] = await Promise.all([client.routine(id), client.runs(id)]);
    return { routine, runs };
  }, [client, id]);
  const resource = useResource(load, REFRESH_MS);
  const { data, error, reload } = resource;
  const [busy, setBusy] = useState<'run' | 'pause' | null>(null);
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

  return (
    <Screen title={data?.routine.title ?? 'Routine'} resource={resource} lead={<IconButton icon="chevron.left" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/routines'))} />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (
        <>
          <Card style={styles.card}>
            <View style={styles.line}>
              <View style={styles.grow}>
                <Label variant="strong">{scheduleText(data.routine.schedule)}</Label>
                <Label variant="small" color="textSoft">
                  {data.routine.nextRunAt ? `Next run ${relativeTime(Date.parse(data.routine.nextRunAt))}` : 'Paused'}
                </Label>
              </View>
              <Switch
                accessibilityLabel="Run on schedule"
                value={!data.routine.paused}
                disabled={busy !== null}
                trackColor={{ true: theme.accentFill }}
                onValueChange={(isOn) => void act('pause', () => client.pauseRoutine(id, !isOn))}
              />
            </View>
            <Label color="textSoft" selectable>
              {data.routine.prompt}
            </Label>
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
                  detail={reason || (trigger === 'manual' ? 'Started by you' : 'On schedule')}
                  end={<Chip text={text} tone={tone} />}
                  onPress={() => openRun(sessionId)}
                />
              );
            })}
          </Card>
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
