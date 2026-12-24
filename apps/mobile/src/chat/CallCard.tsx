import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import type { CallKind } from '../lib/calls';
import { durationText } from '../lib/when';
import type { Call, CallState } from '../state/transcript';
import { Button } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon, type IconName } from '../ui/Icon';
import { Label } from '../ui/Label';
import { CodeBox } from '../ui/Markdown';
import { Chip } from '../ui/Row';
import { radius, space, TOUCH, useTheme } from '../ui/theme';

const ICONS: Readonly<Record<CallKind, IconName>> = { read: 'doc.text', list: 'folder', write: 'square.and.pencil', command: 'terminal', memory: 'star', other: 'puzzlepiece.extension' };

const STATES = {
  queued: ['Waiting', 'quiet'],
  needs_approval: ['Needs you', 'warn'],
  running: ['Running', 'accent'],
  ok: ['Done', 'good'],
  error: ['Failed', 'danger'],
  denied: ['Denied', 'quiet'],
  interrupted: ['Interrupted', 'warn'],
  cancelled: ['Stopped', 'quiet'],
  blocked: ['Blocked', 'danger'],
} as const satisfies Record<CallState, readonly [string, string]>;

export type Decide = (callId: string, decision: 'approve' | 'deny') => void;

export function ApprovalCard({ call, isDeciding, onDecide }: { call: Call; isDeciding: boolean; onDecide: Decide }) {
  const theme = useTheme();
  return (
    <Card style={[styles.approval, { borderColor: theme.warn }]}>
      <View style={styles.head}>
        <Icon name={ICONS[call.icon]} size={18} color={theme.warn} />
        <Label variant="strong" style={styles.grow}>
          {call.title}
        </Label>
      </View>
      {call.reason !== '' && (
        <Label variant="small" color="textSoft">
          {`Orbit asks first, because this ${call.reason}.`}
        </Label>
      )}
      <CodeBox text={call.input} title={call.tool} />
      <View style={styles.choices}>
        <Button label="Deny" kind="soft" disabled={isDeciding} onPress={() => onDecide(call.id, 'deny')} style={styles.grow} />
        <Button label="Allow" isBusy={isDeciding} onPress={() => onDecide(call.id, 'approve')} style={styles.grow} />
      </View>
    </Card>
  );
}

export function CallPill({ call, onPress }: { call: Call; onPress: () => void }) {
  const theme = useTheme();
  const [state] = STATES[call.state];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${call.title}, ${state}`}
      accessibilityHint="Opens the activity log"
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={({ pressed }) => [styles.pill, { backgroundColor: theme.wash, borderColor: theme.glassEdge, opacity: pressed ? 0.7 : 1 }]}
    >
      {call.state === 'running' ? <ActivityIndicator size="small" color={theme.accent} /> : <Icon name={ICONS[call.icon]} size={15} color={theme.textSoft} />}
      <Label variant="small" color="textSoft" numberOfLines={1} style={styles.pillText}>
        {call.title}
      </Label>
      <Label variant="small" color={call.state === 'error' || call.state === 'blocked' ? 'danger' : 'textFaint'}>
        {state}
      </Label>
    </Pressable>
  );
}

function Elapsed({ call: { startedAt, endedAt } }: { call: Call }) {
  const [now, setNow] = useState(Date.now);
  const isRunning = startedAt !== null && endedAt === null;
  useEffect(() => {
    if (!isRunning) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isRunning]);
  if (startedAt === null) return null;
  return (
    <Label variant="small" color="textFaint">
      {durationText((endedAt ?? now) - startedAt)}
    </Label>
  );
}

export function CallDetails({ call }: { call: Call }) {
  const theme = useTheme();
  const [isOpen, setOpen] = useState(false);
  const [text, tone] = STATES[call.state];
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        accessibilityLabel={`${call.title}, ${text}`}
        onPress={() => {
          haptics.tap();
          setOpen(!isOpen);
        }}
        style={styles.details}
      >
        <Icon name={ICONS[call.icon]} size={18} color={theme.text} />
        <View style={styles.grow}>
          <Label variant="strong" numberOfLines={isOpen ? 0 : 2}>
            {call.title}
          </Label>
          <View style={styles.when}>
            <Label variant="small" color="textFaint">
              {new Date(call.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </Label>
            <Elapsed call={call} />
          </View>
        </View>
        <Chip text={text} tone={tone} />
        <Icon name={isOpen ? 'chevron.up' : 'chevron.down'} size={12} color={theme.textFaint} />
      </Pressable>
      {isOpen && (
        <>
          <CodeBox title="Input" text={call.input} />
          {call.output !== '' && <CodeBox title="Result" text={call.output} />}
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  approval: { gap: space.m, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  grow: { flex: 1 },
  choices: { flexDirection: 'row', gap: space.m },
  pill: { minHeight: 36, maxWidth: '100%', alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: space.s, paddingHorizontal: space.m, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth },
  pillText: { flexShrink: 1 },
  details: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: space.m },
  when: { flexDirection: 'row', gap: space.m },
});
