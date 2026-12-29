import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { FollowUps } from '../api/client';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Label } from '../ui/Label';
import { Sheet } from '../ui/Sheet';
import { space } from '../ui/theme';
import type { useFollowUps } from './use-follow-ups';

export function FollowUpSheet({ followUps, online, onClose }: {
  followUps: ReturnType<typeof useFollowUps>; online: boolean; onClose(): void;
}) {
  const { queue, busy, problem, setPaused } = followUps;
  const disabled = !online || busy;
  if (!queue) return null;
  return (
    <Sheet title="Queued messages" isOpen onClose={onClose}>
      {!online && <Label color="warn">Reconnect to change the queue.</Label>}
      {problem && <Label color="danger" accessibilityRole="alert">{problem}</Label>}
      {queue.messages.length === 0 && <Label color="textSoft">No queued messages</Label>}
      <Label color="textSoft">{queue.paused ? 'Queue paused' : 'Queue active'}</Label>
      <Button label={queue.paused ? 'Resume queue' : 'Pause queue'} kind="soft" disabled={disabled} onPress={() => void setPaused(!queue.paused)} />
      {queue.messages.map((message, index) => (
        <MessageRow key={message.id} message={message} index={index} disabled={disabled} followUps={followUps} />
      ))}
    </Sheet>
  );
}

// Keep an independent draft and its original revision across queue polls and edits to other rows.
function MessageRow({ message: { id, text, revision }, index, disabled, followUps: { edit, cancel, busy } }: {
  message: FollowUps['messages'][number]; index: number; disabled: boolean; followUps: ReturnType<typeof useFollowUps>;
}) {
  const [draft, setDraft] = useState<{ text: string; revision: string } | null>(null);
  const changed = draft && draft.revision !== revision;
  return (
    <View style={styles.message}>
      {changed && <Label color="warn" accessibilityRole="alert">This message changed. Currently queued: {text}</Label>}
      {draft ? (
        <Field label={`Edit queued message ${index + 1}`} editable={!busy} value={draft.text} onChangeText={(value) => setDraft({ ...draft, text: value })} multiline />
      ) : <Label>{text}</Label>}
      {!revision && <Label color="textSoft">Update Skydocked on your computer to edit this message.</Label>}
      <View style={styles.actions}>
        {draft ? (
          <>
            <Button label={changed ? 'Replace newer message' : 'Save edit'} kind="soft" disabled={disabled || !revision || !draft.text.trim()} onPress={async () => {
              if (revision && await edit(id, draft.text, revision)) setDraft(current => current === draft ? null : current);
            }} />
            <Button label="Discard edit" kind="soft" disabled={busy} onPress={() => setDraft(null)} />
          </>
        ) : <Button label="Edit" kind="soft" disabled={disabled || !revision} onPress={() => revision && setDraft({ text, revision })} />}
        <Button label="Cancel message" kind="soft" disabled={disabled} onPress={() => void cancel(id)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  message: { gap: space.s, paddingVertical: space.s },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
});
