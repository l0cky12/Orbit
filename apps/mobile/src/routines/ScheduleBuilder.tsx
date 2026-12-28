import { StyleSheet, View } from 'react-native';
import { DAYS, localZone, scheduleText } from '../lib/when';
import { Choices, type Choice } from '../ui/Choices';
import { Field } from '../ui/Field';
import { Label } from '../ui/Label';
import { space } from '../ui/theme';
import { chooseRepeat, typeCron, type Repeat, type ScheduleDraft, type Unit } from './schedule-draft';
import type { Preview } from './schedule-preview';

const REPEATS: readonly Choice<Repeat>[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'days', label: 'Chosen days' },
  { value: 'interval', label: 'Interval' },
  { value: 'advanced', label: 'Advanced' },
];
const DAY_CHOICES = DAYS.map((day, value) => ({ value, label: day.slice(0, 3), accessibilityLabel: day }));
const UNITS: readonly Choice<Unit>[] = [
  { value: 'minute', label: 'Minutes' },
  { value: 'hour', label: 'Hours' },
];

type BuilderProps = { draft: ScheduleDraft; disabled: boolean; onChange: (draft: ScheduleDraft) => void };

function Advanced({ draft, disabled, onChange }: BuilderProps) {
  const { advanced } = draft;
  const isCron = advanced.kind === 'cron';
  const zone = isCron && advanced.timezone !== localZone() ? advanced.timezone : null;
  return (
    <>
      <Field
        testID="routine-cron"
        label="Cron schedule"
        placeholder="0 9 1 * *"
        value={isCron ? advanced.expression : ''}
        onChangeText={(text) => onChange(typeCron(draft, text))}
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="numbers-and-punctuation"
      />
      <Label variant="small" color="textSoft">
        {isCron ? 'Five parts: minute, hour, day of the month, month and day of the week.' : `This routine runs ${scheduleText(advanced).toLowerCase()}. Write a cron schedule to replace that.`}
        {zone && ` The times are in the ${zone} time zone.`}
      </Label>
    </>
  );
}

export function ScheduleBuilder({ draft, disabled, onChange }: BuilderProps) {
  const { repeat, time, days, count, unit } = draft;
  const change = (patch: Partial<ScheduleDraft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <View style={styles.group}>
        <Label variant="small" color="textSoft">
          When
        </Label>
        <Choices options={REPEATS} chosen={[repeat]} disabled={disabled} onPick={(next) => onChange(chooseRepeat(draft, next))} />
      </View>
      {repeat === 'days' && (
        <Choices options={DAY_CHOICES} chosen={days} disabled={disabled} onPick={(day) => change({ days: days.includes(day) ? days.filter((each) => each !== day) : [...days, day] })} />
      )}
      {(repeat === 'daily' || repeat === 'weekdays' || repeat === 'days') && (
        <Field
          testID="routine-time"
          label="Time"
          placeholder="9:00 AM"
          value={time}
          onChangeText={(text) => change({ time: text })}
          editable={!disabled}
          autoCapitalize="characters"
          autoCorrect={false}
          keyboardType="numbers-and-punctuation"
        />
      )}
      {repeat === 'interval' && (
        <>
          <Field testID="routine-count" label="Every" value={count} onChangeText={(text) => change({ count: text })} editable={!disabled} keyboardType="number-pad" />
          <Choices options={UNITS} chosen={[unit]} disabled={disabled} onPick={(next) => change({ unit: next })} />
        </>
      )}
      {repeat === 'advanced' && <Advanced draft={draft} disabled={disabled} onChange={onChange} />}
    </>
  );
}

const dayOf = (run: Date) =>
  run.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(run.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
const timeOf = (run: Date) => run.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** `isKept` means that the routine already has this schedule, so a save leaves its planned times alone. */
type PreviewProps = { preview: Preview; isKept: boolean; isPaused: boolean };

export function SchedulePreview({ preview, isKept, isPaused }: PreviewProps) {
  if ('problem' in preview) {
    return (
      <Label variant="small" color={isKept ? 'textSoft' : 'danger'} accessibilityRole={isKept ? undefined : 'alert'}>
        {isKept ? 'Skydocked can’t preview this schedule. It stays as it is until you change it.' : preview.problem}
      </Label>
    );
  }
  const { schedule, summary, runs } = preview;
  return (
    <View style={styles.group}>
      <Label variant="strong">{summary}</Label>
      {isPaused ? (
        <Label variant="small" color="textSoft">
          This routine is paused. It runs again after you turn on Run on schedule.
        </Label>
      ) : (
        <>
          <Label variant="small" color="textSoft">
            {`Next ${runs.length === 1 ? 'run' : `${runs.length} runs`}, in your local time`}
          </Label>
          {runs.map((run) => (
            <View key={run.getTime()} accessible style={styles.run}>
              <Label style={styles.day}>{dayOf(run)}</Label>
              <Label>{timeOf(run)}</Label>
            </View>
          ))}
          {schedule.kind === 'interval' && !isKept && (
            <Label variant="small" color="textSoft">
              Counted from the moment you save.
            </Label>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space.s },
  run: { flexDirection: 'row', gap: space.m },
  day: { flex: 1 },
});
