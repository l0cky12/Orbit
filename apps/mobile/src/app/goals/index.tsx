import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { problemText } from '../../api/client';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { space, useTheme } from '../../ui/theme';

function Field({ label, text, onText }: { label: string; text: string; onText: (value: string) => void }) {
  const theme = useTheme();
  return <View style={styles.field}>
    <Label variant="small">{label}</Label>
    <TextInput accessibilityLabel={label} value={text} onChangeText={onText} maxLength={500} multiline style={[styles.input, { color: theme.text, backgroundColor: theme.key }]} />
  </View>;
}

export default function GoalsScreen() {
  const { sourceKind, sourceId } = useLocalSearchParams<{ sourceKind?: string; sourceId?: string }>();
  const client = useClient();
  const router = useRouter();
  const resource = useResource(client.goals);
  const [outcome, setOutcome] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [trigger, setTrigger] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const source = sourceId && (sourceKind === 'chat' || sourceKind === 'routine') ? { kind: sourceKind, id: sourceId } as const : null;
  const tracked = source && resource.data?.find((goal) => goal.closedAt === null && goal.source.kind === source.kind && goal.source.id === source.id);
  const open = (id: string) => router.push({ pathname: '/goals/[id]', params: { id } });
  const save = async () => {
    if (!source || busy) return;
    setBusy(true);
    setError('');
    try {
      const goal = await client.trackGoal({ source, outcome, nextStep, trigger });
      open(goal.id);
    } catch (failure) {
      setError(problemText(failure));
    } finally {
      setBusy(false);
    }
  };
  return <Screen title="Goals" resource={resource} lead={<IconButton icon="chevron.left" label="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} />}>
    {resource.error ? <Trouble error={resource.error} onRetry={() => void resource.reload()} /> : null}
    {tracked && <Button label="Open tracked goal" onPress={() => open(tracked.id)} />}
    {source && resource.data && !tracked && <Card style={styles.field}>
      <Label variant="strong">{`Track this ${source.kind}`}</Label>
      <Field label="Intended outcome" text={outcome} onText={setOutcome} />
      <Field label="Accepted next step" text={nextStep} onText={setNextStep} />
      <Field label="What triggers the next check?" text={trigger} onText={setTrigger} />
      {error !== '' && <Label color="danger">{error}</Label>}
      <Button label="Track goal" isBusy={busy} disabled={!outcome.trim() || !nextStep.trim() || !trigger.trim()} onPress={() => void save()} />
    </Card>}
    {resource.data?.length ? <Card>{resource.data.map((goal) =>
      <Row key={goal.id} title={goal.outcome} end={goal.closedAt ? <Chip text="Closed" tone="quiet" /> : undefined} onPress={() => open(goal.id)} />,
    )}</Card> : resource.data && <Label color="textSoft">No tracked goals yet.</Label>}
  </Screen>;
}

const styles = StyleSheet.create({
  field: { gap: space.s },
  input: { borderRadius: 12, padding: space.m, minHeight: 44, fontSize: 16 },
});
