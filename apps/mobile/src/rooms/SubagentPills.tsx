import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet } from 'react-native';
import { ApprovalCard } from '../chat/CallCard';
import { useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { Button } from '../ui/Button';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { LongMarkdown } from '../ui/LongText';
import { Chip } from '../ui/Row';
import { Sheet } from '../ui/Sheet';
import { radius, space, TOUCH, useTheme } from '../ui/theme';
import { lookOf, pillsOf } from './pills';
import { callOf } from './room';
import type { Subagent } from './schema';
import { useActions } from './use-actions';
import { WaitingCardView } from './WaitingCards';

const REFRESH_MS = 3_000;

function WorkerSheet({ worker, onChanged, onClose }: { worker: Subagent | undefined; onChanged: () => Promise<void>; onClose: () => void }) {
  const { busy, problem, decide, settle, stopWorker } = useActions(onChanged);
  const look = worker && lookOf(worker);
  return (
    <Sheet title={worker?.title ?? 'Worker'} isOpen={worker !== undefined} onClose={onClose}>
      {worker && look && (
        <>
          <Chip text={look.text} tone={look.tone} />
          {worker.status === 'running' ? (
            <Label color="textSoft">{worker.approvals.length > 0 ? 'Waiting for your approval' : worker.activity || 'Starting'}</Label>
          ) : worker.result.trim() === '' ? (
            worker.cards.length === 0 && <Label color="textSoft">It left no result.</Label>
          ) : (
            <LongMarkdown text={worker.result} />
          )}
          {worker.approvals.map((approval) => (
            <ApprovalCard key={approval.callId} call={callOf(approval)} isDeciding={busy.includes(approval.callId)} onDecide={(callId, decision) => decide(approval.sessionId, callId, decision)} />
          ))}
          {worker.cards.map((card) => (
            <WaitingCardView key={card.callId} card={card} isBusy={worker.status === 'running' || busy.includes(card.callId)} onSettle={settle} />
          ))}
          {problem && (
            <Label variant="small" color="danger" accessibilityRole="alert">
              {problem}
            </Label>
          )}
          {worker.status === 'running' && <Button label="Stop" icon="stop.fill" kind="stop" feel="stop" isBusy={busy.includes(worker.id)} onPress={() => stopWorker(worker.id)} />}
        </>
      )}
    </Sheet>
  );
}

type Props = { workers: readonly Subagent[]; onChanged: () => Promise<void> };

/** A row of the background workers that run now or ended a moment ago. */
export function SubagentPills({ workers, onChanged }: Props) {
  const theme = useTheme();
  const [openId, setOpenId] = useState<string | null>(null);
  const pills = pillsOf(workers, Date.now());
  const open = workers.find(({ id }) => id === openId);
  if (pills.length === 0 && !open) return null;
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.row} style={styles.scroll}>
        {pills.map((worker) => {
          const look = lookOf(worker);
          return (
            <Pressable
              key={worker.id}
              accessibilityRole="button"
              accessibilityLabel={`Worker ${worker.title}, ${look.text}`}
              accessibilityHint="Opens the worker"
              onPress={() => {
                haptics.tap();
                setOpenId(worker.id);
              }}
              style={({ pressed }) => [styles.pill, { backgroundColor: theme.wash, borderColor: look.tone === 'warn' ? theme.warn : theme.glassEdge, opacity: pressed ? 0.7 : 1 }]}
            >
              {look.icon ? <Icon name={look.icon} size={15} color={theme[look.tone === 'quiet' ? 'textSoft' : look.tone]} /> : <ActivityIndicator size="small" color={theme.accent} />}
              <Label variant="small" numberOfLines={1} style={styles.title}>
                {worker.title}
              </Label>
              <Label variant="small" color={look.tone === 'quiet' ? 'textFaint' : look.tone}>
                {look.text}
              </Label>
            </Pressable>
          );
        })}
      </ScrollView>
      <WorkerSheet worker={open} onChanged={onChanged} onClose={() => setOpenId(null)} />
    </>
  );
}

/** The pills of one chat. They stay hidden when the chat has no workers, or when Skydocked on the computer is too old to have them. */
export function SessionSubagents({ sessionId }: { sessionId: string | null }) {
  const client = useClient();
  const load = useCallback(() => (sessionId === null ? Promise.resolve([]) : client.subagents(sessionId)), [client, sessionId]);
  const { data, reload } = useResource(load, REFRESH_MS);
  return data ? <SubagentPills workers={data} onChanged={reload} /> : null;
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 0 },
  row: { gap: space.s, paddingHorizontal: space.m, paddingTop: space.xs },
  pill: { minHeight: TOUCH, maxWidth: 280, flexDirection: 'row', alignItems: 'center', gap: space.s, paddingHorizontal: space.m, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth },
  title: { flexShrink: 1 },
});
