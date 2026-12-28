import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import type { GoalActivity, GoalReference } from '../../goals/schema';
import { problemText } from '../../api/client';
import { cardParams } from '../../decisions/source';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';

const ACTIVITY = { check: 'Check', handoff: 'Bot handoff', evidence: 'Evidence', decision: 'Decision' };
function Activity({ entry, open }: { entry: GoalActivity; open: (reference: GoalReference) => void }) {
  const newer = entry.reference.kind === 'page' && entry.reference.stale ? ' · Newer version available' : '';
  return <Row title={entry.title} detail={`${ACTIVITY[entry.kind]} · ${new Date(entry.at).toLocaleString()}${newer}`} onPress={() => open(entry.reference)} />;
}

export default function GoalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const client = useClient();
  const router = useRouter();
  const resource = useResource(useCallback(() => client.goal(id), [client, id]), 4_000);
  const { data, error, reload } = resource;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const open = (reference: GoalReference) => {
    switch (reference.kind) {
      case 'page':
        router.push({ pathname: '/goals/source', params: { kind: 'page', id: reference.id, version: String(reference.version) } });
        break;
      case 'session':
        router.push({ pathname: '/goals/source', params: { kind: 'session', sessionId: reference.sessionId, ...(reference.turnId && { turnId: reference.turnId }) } });
        break;
      case 'approval':
      case 'draft':
      case 'question':
        router.push({ pathname: '/chat/[id]', params: cardParams(reference) });
        break;
    }
  };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      await work();
      await reload();
    } catch (failure) {
      setProblem(problemText(failure));
    } finally {
      setBusy(false);
    }
  };
  return <Screen title="Goal" resource={resource} lead={<IconButton icon="chevron.left" label="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/goals')} />}>
    {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
    {problem !== '' && <Label color="danger">{problem}</Label>}
    {data && <>
      {error ? <Label color="warn">Showing the last loaded goal.</Label> : null}
      <Card>
        <Label variant="heading">{data.goal.outcome}</Label>
        {data.goal.closedAt && <Label>Closed</Label>}
        <Row title="Owner" detail={data.goal.owner === 'local' ? 'This Skydocked profile' : 'This Skydocked Home account'} />
        <Row title="Source" detail={data.sourceTitle === null ? data.goal.source.kind === 'routine' ? 'The original routine and its run history are unavailable.' : 'The original chat is unavailable on this profile.' : data.sourceTitle || 'Chat'}
          onPress={data.sourceTitle === null ? undefined : () => data.goal.source.kind === 'routine'
            ? router.push({ pathname: '/routine/[id]', params: { id: data.goal.source.id } })
            : router.push({ pathname: '/chat/[id]', params: { id: data.goal.source.id } })} />
        <Row title="Accepted next step" detail={data.goal.nextStep} />
        <Row title="Next check" detail={data.goal.trigger} />
        {data.schedule?.paused && <Label color="textSoft">Schedule paused</Label>}
        {data.schedule?.nextRunAt && <Label color="textSoft">{new Date(data.schedule.nextRunAt).toLocaleString()}</Label>}
      </Card>
      <Card>
        <Label variant="strong">Last meaningful change</Label>
        {data.lastChange ? <Activity entry={data.lastChange} open={open} /> : <Label color="textSoft">No change recorded yet.</Label>}
        {data.evidence && data.evidence.id !== data.lastChange?.id && <Activity entry={data.evidence} open={open} />}
      </Card>
      <Card>
        <Label variant="strong">Pending decisions</Label>
        {data.pending.length ? data.pending.map((entry) => <Activity key={entry.id} entry={entry} open={open} />)
          : <Label color="textSoft">Nothing waiting for a decision.</Label>}
      </Card>
      {data.suggestion && <Card>
        <Label variant="strong">Suggested next step</Label>
        <Label>{data.suggestion.action}</Label>
        <Label color="textSoft">{data.suggestion.reason}</Label>
        <Activity entry={data.suggestion.source} open={open} />
      </Card>}
      <Card>
        <Label variant="strong">Timeline</Label>
        {data.unavailableSources > 0 && data.sourceTitle !== null && <Label color="textSoft">Some original conversations are unavailable.</Label>}
        {data.timeline.length ? data.timeline.map((entry) => <Activity key={entry.id} entry={entry} open={open} />)
          : <Label color="textSoft">No activity recorded yet.</Label>}
      </Card>
      {data.goal.closedAt === null && <Button label="Close goal" kind="soft" isBusy={busy} onPress={() => {
        const hasSchedule = data.schedule !== null && !data.schedule.paused;
        Alert.alert('Close goal?', hasSchedule ? 'Choose whether the routine should keep running.' : data.goal.outcome, [
          { text: 'Cancel', style: 'cancel' },
          { text: hasSchedule ? 'Close and keep schedule' : 'Close', onPress: () => void act(() => client.closeGoal(id, false)) },
          ...(hasSchedule ? [{ text: 'Close and pause schedule', onPress: () => void act(() => client.closeGoal(id, true)) }] : []),
        ]);
      }} />}
    </>}
  </Screen>;
}
