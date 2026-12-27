import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Label } from '../ui/Label';
import { Sheet } from '../ui/Sheet';
import { space } from '../ui/theme';
import type { useFollowUps } from './use-follow-ups';

export function FollowUpSheet({ followUps, online, onClose }: {
  followUps: ReturnType<typeof useFollowUps>; online: boolean; onClose(): void;
}) {
  const { queue, busy, problem, edit, cancel, setPaused } = followUps;
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const disabled = !online || busy;
  if (!queue) return null;
  return (
    <Sheet title="Queued messages" isOpen onClose={onClose}>
      {!online && <Label color="warn">Reconnect to change the queue.</Label>}
      {problem && <Label color="danger" accessibilityRole="alert">{problem}</Label>}
      {queue.messages.length === 0 && <Label color="textSoft">No queued messages</Label>}
      <Label color="textSoft">{queue.paused ? 'Queue paused' : 'Queue active'}</Label>
      <Button label={queue.paused ? 'Resume queue' : 'Pause queue'} kind="soft" disabled={disabled} onPress={() => void setPaused(!queue.paused)} />
      {queue.messages.map(({ id, text }, index) => (
        <View key={id} style={styles.message}>
          {editing?.id === id ? (
            <Field label={`Edit queued message ${index + 1}`} value={editing.text} onChangeText={(value) => setEditing({ id, text: value })} multiline />
          ) : (
            <Label>{text}</Label>
          )}
          <View style={styles.actions}>
            {editing?.id === id ? (
              <>
                <Button label="Save edit" kind="soft" disabled={disabled || !editing.text.trim()} onPress={async () => {
                  if (await edit(id, editing.text)) setEditing(null);
                }} />
                <Button label="Discard edit" kind="soft" onPress={() => setEditing(null)} />
              </>
            ) : <Button label="Edit" kind="soft" disabled={disabled} onPress={() => setEditing({ id, text })} />}
            <Button label="Cancel message" kind="soft" disabled={disabled} onPress={async () => {
              if (await cancel(id) && editing?.id === id) setEditing(null);
            }} />
          </View>
        </View>
      ))}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  message: { gap: space.s, paddingVertical: space.s },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
});
