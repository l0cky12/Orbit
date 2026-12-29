import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import type { Routine } from '../api/schema';
import { scheduleText } from '../lib/when';
import { useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { Choices } from '../ui/Choices';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { confirmDiscard, useSave } from '../ui/editing';
import { Label } from '../ui/Label';
import { Sheet } from '../ui/Sheet';
import { draftOf, isChanged, isComplete, isScheduleChanged, saveDraft, type Draft } from './edit';
import { RoutineHost } from './RoutineHost';
import { ScheduleBuilder, SchedulePreview } from './ScheduleBuilder';
import { writeSchedule } from './schedule-draft';
import { previewOf } from './schedule-preview';

function BotPicker({ picked, disabled, choose }: { picked?: string; disabled: boolean; choose: (id: string) => void }) {
  const client = useClient();
  const { data, error, reload } = useResource(client.agents);
  if (error) return <Button label="Load bots again" kind="soft" onPress={() => void reload()} />;
  if (!data) return <Label color="textSoft">Loading bots</Label>;
  if (!data.length) return <Label color="textSoft">Add a bot on the desktop before creating a routine.</Label>;
  return (
    <>
      <Label color="textSoft" variant="small">Which bot should run this routine?</Label>
      <Choices options={data.map(({ id, name }) => ({ value: id, label: name }))} chosen={picked ? [picked] : []} disabled={disabled} onPick={choose} />
    </>
  );
}

const TICK_MS = 10_000;

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type Props = { routine: Routine | null; onClose: () => void; onSaved: (routine: Routine) => void };

/** Show it only while it is needed, so that each time starts with the saved routine. */
export function RoutineEditor({ routine: latest, onClose, onSaved }: Props) {
  const client = useClient();
  /* The screen behind keeps loading the routine. Changes are measured from the one that the form opened with. */
  const [routine] = useState(latest);
  const [draft, setDraft] = useState(() => draftOf(routine));
  const { isSaving, problem, save } = useSave();
  const now = useNow();
  const change = (part: Partial<Draft>) => setDraft((before) => ({ ...before, ...part }));
  const hasChanges = isChanged(draft, routine);
  const isKept = routine !== null && !isScheduleChanged(draft.when, routine);
  const planned = isKept ? latest?.nextRunAt : null;
  const preview = useMemo(() => previewOf(writeSchedule(draft.when), now, planned ? new Date(planned) : null), [draft.when, now, planned]);
  const needsBot = client.account && !routine;
  const canSave = (!needsBot || !!draft.botId) && hasChanges && isComplete(draft) && (isKept || !('problem' in preview));

  const close = () => {
    if (isSaving) return;
    if (!hasChanges) return onClose();
    confirmDiscard(onClose);
  };

  return (
    <Sheet title={routine ? 'Edit routine' : 'New routine'} isOpen onClose={close} canSwipeAway={!hasChanges && !isSaving}>
      {needsBot && <BotPicker picked={draft.botId} disabled={isSaving} choose={(botId) => change({ botId })} />}
      <Field testID="routine-title" label="Title" placeholder="Plan the day" value={draft.title} onChangeText={(title) => change({ title })} editable={!isSaving} maxLength={200} />
      <Field
        testID="routine-prompt"
        label="What Skydocked should do"
        placeholder="Read my notes and list the three most important tasks."
        value={draft.prompt}
        onChangeText={(prompt) => change({ prompt })}
        editable={!isSaving}
        multiline
        style={styles.prompt}
      />
      {routine?.schedule.kind === 'event' ? (
        <Label variant="small" color="textSoft">
          {scheduleText(routine.schedule)}. {client.account
            ? 'Choose a schedule on any desktop signed in to Skydocked Home.'
            : 'Change what starts this routine in Skydocked on your computer.'}
        </Label>
      ) : (
        <>
          <ScheduleBuilder draft={draft.when} disabled={isSaving} onChange={(when) => change({ when })} />
          <SchedulePreview preview={preview} isKept={isKept} isPaused={latest?.paused ?? draft.startPaused ?? false} />
        </>
      )}
      <View style={styles.alerts}>
        <Label style={styles.alertLabel}>Alert only when the result changes</Label>
        <Switch accessibilityLabel="Alert only when the result changes" value={draft.changeAlerts} disabled={isSaving} onValueChange={(changeAlerts) => change({ changeAlerts })} />
      </View>
      {!routine && (
        <>
          <RoutineHost />
          <View style={styles.alerts}>
            <Label style={styles.alertLabel}>Start paused to test with Run now and compare the reply on both devices</Label>
            <Switch accessibilityLabel="Start paused" value={!!draft.startPaused} disabled={isSaving} onValueChange={(startPaused) => change({ startPaused })} />
          </View>
        </>
      )}
      {problem && (
        <Label variant="small" color="danger" accessibilityRole="alert">
          {problem}
        </Label>
      )}
      <Button label="Save routine" disabled={!canSave} isBusy={isSaving} onPress={() => void save(() => saveDraft(client, draft, routine), onSaved)} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  alerts: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  alertLabel: { flex: 1 },
  /* A fixed height keeps the cursor above the keyboard in a long text. */
  prompt: { height: 120, textAlignVertical: 'top' },
});
