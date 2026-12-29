import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { QuestionCardView, type Settle } from '../question-card/QuestionCardView';
import { TeammateMessage } from '../rooms/TeammateMessage';
import type { Outgoing } from '../state/chat';
import type { Saving } from '../state/connection';
import { unsentStatus } from './draft-status';
import type { Entry } from '../state/transcript';
import { writtenPage } from '../pages/calls';
import { PageCard } from '../pages/PageCard';
import { Button } from '../ui/Button';
import { holdProps, type Hold } from '../ui/hold';
import { Label } from '../ui/Label';
import { Markdown } from '../ui/Markdown';
import { radius, space, useTheme } from '../ui/theme';
import { ApprovalCard, type Decide } from './CallCard';
import { VaultFormDone } from '../cards/vault-form/VaultFormCard';
import { DraftSendCard } from '../cards/draft-send/DraftSendCard';
import { draftCardOf } from '../cards/draft-send/schema';

export function UserBubble({ text, isPending = false, onLongPress }: Hold & { text: string; isPending?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable testID="user-message" accessibilityRole="text" {...holdProps(onLongPress)} style={[styles.user, { backgroundColor: theme.accentFill, opacity: isPending ? 0.6 : 1 }]}>
      <Label selectable={!onLongPress} style={styles.userText}>
        {text}
      </Label>
    </Pressable>
  );
}

type Props = { sessionId: string | null; entry: Entry; deciding: readonly string[]; isRunning: boolean; onDecide: Decide; onSettle: Settle; onOpenMenu: (entryId: string) => void };

export const EntryRow = memo(function EntryRow({ sessionId, entry, deciding, isRunning, onDecide, onSettle, onOpenMenu }: Props) {
  const openMenu = () => onOpenMenu(entry.id);
  const draftCard = entry.kind === 'call' && draftCardOf(entry);
  if (draftCard) return <DraftSendCard id={draftCard} fallback={<Label color="textSoft">Message draft</Label>} />;
  switch (entry.kind) {
    case 'user':
      return <UserBubble text={entry.text} onLongPress={openMenu} />;
    case 'teammate':
      return <TeammateMessage name={entry.name} text={entry.text} />;
    case 'assistant':
      return <Markdown text={entry.text} onLongPress={openMenu} />;
    case 'call': {
      if (entry.state === 'blocked' && entry.reason) return <Label variant="small" color="textSoft">{entry.reason}</Label>;
      if (entry.state === 'ok' && entry.teammateReceipt) return <Label variant="small" color="textSoft">{entry.teammateReceipt}</Label>;
      const written = writtenPage(entry);
      if (written) return <PageCard {...written} />;
      if (entry.state === 'needs_approval') return <ApprovalCard call={entry} isDeciding={deciding.includes(entry.id)} onDecide={onDecide} />;
      if (entry.vaultRequest && entry.approval && entry.approval !== 'waiting') return <VaultFormDone form={entry.vaultRequest.form} outcome={entry.approval} />;
      return null;
    }
    case 'question':
      return <QuestionCardView sessionId={sessionId} card={entry.card} isBusy={isRunning || deciding.includes(entry.card.callId)} onSettle={onSettle} />;
    case 'note':
      return (
        <Label variant="small" color={entry.tone === 'bad' ? 'danger' : 'textFaint'} selectable style={styles.note}>
          {entry.text}
        </Label>
      );
    default:
      return entry satisfies never;
  }
});

export function OutgoingRow({ outgoing: { text, problem }, saving = 'saved', onRetry, onEdit, onDiscard }: { outgoing: Outgoing; saving?: Saving; onRetry: () => void; onEdit: () => void; onDiscard: () => void }) {
  return (
    <View style={styles.outgoing}>
      <UserBubble text={text} isPending />
      {problem && (
        <>
          <Label variant="small" color="danger" style={styles.problem}>
            {`Not sent. ${problem}`}
          </Label>
          <Label variant="small" color={saving === 'failed' ? 'danger' : 'textSoft'} style={styles.problem} testID="unsent-status">
            {unsentStatus(saving)}
          </Label>
          <View style={styles.actions}>
            <Button label="Delete" kind="soft" feel="tap" onPress={onDiscard} style={styles.action} />
            <Button label="Edit" kind="soft" feel="tap" onPress={onEdit} style={styles.action} />
            <Button label="Send again" onPress={onRetry} style={styles.action} />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  user: { alignSelf: 'flex-end', maxWidth: '85%', borderRadius: radius.bubble, borderCurve: 'continuous', borderBottomRightRadius: 6, paddingHorizontal: space.l, paddingVertical: 10 },
  userText: { color: '#ffffff' },
  note: { textAlign: 'center' },
  outgoing: { gap: space.s },
  problem: { textAlign: 'right' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.s },
  action: { minHeight: 44, paddingHorizontal: 18 },
});
