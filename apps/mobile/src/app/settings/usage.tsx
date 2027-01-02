import { useCallback, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import { breakdown, compact, tokensIn, Usage, UsageLimits, usageWeek, type Grouping, type Week } from '../../settings/usage';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Choices, type Choice } from '../../ui/Choices';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { Sheet } from '../../ui/Sheet';
import { space, useTheme } from '../../ui/theme';

const GROUPINGS: readonly Choice<Grouping>[] = [
  { value: 'bot', label: 'Bot' },
  { value: 'model', label: 'Model' },
  { value: 'provider', label: 'Provider' },
  { value: 'routine', label: 'Routine' },
  { value: 'source', label: 'Source' },
];
const CHART = 96;

function Daily({ week, daily }: { week: Week; daily: readonly number[] }) {
  const theme = useTheme();
  const peak = Math.max(...daily, 1);
  return (
    <View style={styles.chart}>
      {week.days.map((day, index) => {
        const tokens = daily[index] ?? 0;
        const isToday = index === week.today;
        return (
          <View key={day.toISOString()} style={styles.day} accessible accessibilityLabel={`${day.toLocaleDateString(undefined, { weekday: 'long' })}, ${compact(tokens)} tokens`}>
            <Label variant="small" color="textSoft" numberOfLines={1} style={styles.count}>{tokens ? compact(tokens) : ''}</Label>
            <View style={[styles.bar, { height: tokens ? Math.max(4, (tokens / peak) * CHART) : 2, backgroundColor: tokens ? theme.accentFill : theme.key }]} />
            <Label variant="small" color={isToday ? 'text' : 'textSoft'} style={isToday && styles.today}>{day.toLocaleDateString(undefined, { weekday: 'short' })}</Label>
          </View>
        );
      })}
    </View>
  );
}

type Target = { kind: 'bot' | 'routine'; id: string; name: string };
type Edit = Target & { text: string; isSaved: boolean };

export default function UsageSettings() {
  const client = useClient();
  const theme = useTheme();
  const load = useCallback(async () => {
    const week = usageWeek(new Date());
    const [{ calls }, { limits }, agents, routines, overview] = await Promise.all([
      client.request(`/v1/usage?start=${encodeURIComponent(week.start)}&end=${encodeURIComponent(week.end)}`, Usage, { timeoutMs: 30_000 }),
      client.request('/v1/usage-limits', UsageLimits),
      client.agents(),
      client.routines().catch(() => []),
      client.overview(true).catch(() => undefined),
    ]);
    return { week, calls, limits, agents, routines, overview };
  }, [client]);
  const resource = useResource(load);
  const { data, error, reload } = resource;
  const [by, setBy] = useState<Grouping>('bot');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [isBusy, setBusy] = useState(false);

  const used = data && breakdown(data.calls, data.week, by, new Map(data.agents.map(({ id, name }) => [id, name])), data.overview);
  const nameOf = ({ kind, id }: Pick<Target, 'kind' | 'id'>) =>
    (kind === 'bot' ? data?.agents.find((bot) => bot.id === id)?.name : data?.routines.find((routine) => routine.id === id)?.title) ?? (kind === 'bot' ? 'Deleted Bot' : 'Deleted routine');
  const unlimited = data?.agents.filter(({ id }) => !data.limits.some((limit) => limit.kind === 'bot' && limit.id === id)) ?? [];
  const wanted = edit && tokensIn(edit.text);

  const save = async (tokens: number | null) => {
    if (!edit) return;
    setBusy(true);
    try {
      await client.request('/v1/usage-limits', UsageLimits, { method: 'PUT', body: { kind: edit.kind, id: edit.id, tokens } });
      haptics.good();
      setEdit(null);
      await reload();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not save the limit', problemText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Usage" resource={resource} lead={<BackButton fallback="/settings" />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {!data && !error && <Label color="textSoft">Loading usage…</Label>}
      {data && used && (
        <>
          <Card style={styles.card}>
            <Label color="textSoft">This week</Label>
            <Label variant="title">{compact(used.total)} tokens</Label>
            <Daily week={data.week} daily={used.daily} />
            {(used.isEstimated || used.missing > 0) && (
              <Label variant="small" color="textSoft">
                {[used.isEstimated && 'Some numbers are estimates.', used.missing > 0 && `${used.missing} ${used.missing === 1 ? 'call' : 'calls'} did not report tokens.`].filter(Boolean).join(' ')}
              </Label>
            )}
          </Card>
          <Card style={styles.card}>
            <Choices options={GROUPINGS} chosen={[by]} onPick={setBy} />
            {used.groups.length === 0 && <Label color="textSoft">Nothing used this week</Label>}
            {used.groups.map(({ key, name, tokens }) => (
              <View key={key} style={styles.group} accessible accessibilityLabel={`${name}, ${compact(tokens)} tokens`}>
                <View style={styles.line}>
                  <Label numberOfLines={1} style={styles.name}>{name}</Label>
                  <Label color="textSoft">{compact(tokens)}</Label>
                </View>
                <View style={[styles.track, { backgroundColor: theme.key }]}>
                  <View style={[styles.track, { width: `${Math.max(1, (tokens / used.total) * 100)}%`, backgroundColor: theme.accentFill }]} />
                </View>
              </View>
            ))}
          </Card>
          <Card>
            <Label variant="heading">Weekly limits</Label>
            <Label variant="small" color="textSoft">A bot or routine stops when it reaches its limit. The week starts on Monday.</Label>
            {data.limits.map((limit) => (
              <Row
                key={`${limit.kind}:${limit.id}`}
                title={nameOf(limit)}
                detail={limit.used >= limit.tokens ? `Limit of ${compact(limit.tokens)} reached` : `${compact(limit.used)} of ${compact(limit.tokens)} tokens`}
                onPress={() => setEdit({ kind: limit.kind, id: limit.id, name: nameOf(limit), text: String(limit.tokens), isSaved: true })}
              />
            ))}
            {unlimited.map(({ id, name }) => <Row key={id} title={name} detail="No limit" onPress={() => setEdit({ kind: 'bot', id, name, text: '', isSaved: false })} />)}
          </Card>
        </>
      )}
      <Sheet title={edit ? `Limit for ${edit.name}` : 'Limit'} isOpen={edit !== null} onClose={() => setEdit(null)}>
        {edit && (
          <View style={styles.card}>
            <Field label="Tokens each week" placeholder="3M" value={edit.text} onChangeText={(text) => setEdit({ ...edit, text })} autoCapitalize="none" autoCorrect={false} editable={!isBusy} autoFocus />
            <Label variant="small" color="textSoft">{wanted ? `${wanted.toLocaleString()} tokens` : 'Type a number such as 500k, 3M or 1,000,000.'}</Label>
            <Button label="Save limit" disabled={!wanted} isBusy={isBusy} onPress={() => void save(wanted)} />
            {edit.isSaved && <Button label="Remove limit" kind="danger" feel="tap" disabled={isBusy} onPress={() => void save(null)} />}
          </View>
        )}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: space.s },
  day: { flex: 1, alignItems: 'center', gap: space.xs },
  count: { fontSize: 11, lineHeight: 14 },
  bar: { width: '70%', maxWidth: 36, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  today: { fontWeight: '700' },
  group: { gap: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  name: { flex: 1 },
  track: { height: 6, borderRadius: 3 },
});
