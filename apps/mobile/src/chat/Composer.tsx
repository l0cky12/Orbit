import { useEffect, useEffectEvent, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { createStore } from '../state/store';
import { useStore } from '../state/use-store';
import { Button } from '../ui/Button';
import { Glass } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, TOUCH, useTheme } from '../ui/theme';
import { createDictation, insertHeard, type Selection, type Voice } from '../voice/dictation';
import { Recording } from '../voice/Recording';
import { speech } from '../voice/speech';

const noSpeech = createStore<{ voice: Voice }>({ voice: { kind: 'idle', notice: null } });

type Props = {
  text: string;
  onChangeText: (text: string) => void;
  model: string;
  status: string | null;
  isStopping: boolean;
  canSend: boolean;
  /** Says whether the text is kept on the phone, or null. */
  saved: string | null;
  isSaveFailing: boolean;
  onSend: (text: string) => void;
  onSendNext?: (() => void) | undefined;
  sendingNext: boolean;
  onStop: () => void;
  onPickModel: () => void;
};

export function Composer({ text, onChangeText, model, status, isStopping, canSend, saved, isSaveFailing, onSend, onSendNext, sendingNext, onStop, onPickModel }: Props) {
  const theme = useTheme();
  const isReady = canSend && text.trim() !== '';
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dictation] = useState(() => speech && createDictation(speech));
  const { voice } = useStore(dictation?.store ?? noSpeech);
  const notice = voice.kind === 'idle' ? voice.notice : null;

  const putHeard = useEffectEvent((heard: string) => {
    const next = insertHeard(text, selection, heard);
    setSelection({ start: next.cursor, end: next.cursor });
    onChangeText(next.text);
  });
  useEffect(() => dictation?.connect(putHeard), [dictation]);
  useEffect(() => {
    if (notice !== null) AccessibilityInfo.announceForAccessibility(notice);
  }, [notice]);

  const send = () => {
    haptics.press();
    onSend(text);
  };

  return (
    <View style={styles.dock}>
      {status !== null && (
        <Glass style={styles.working}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Label variant="small" color="textSoft" numberOfLines={2} style={styles.grow} accessibilityLiveRegion="polite">
            {status}
          </Label>
          <Button label={isStopping ? 'Stopping' : 'Stop'} icon="stop.fill" kind="stop" feel="stop" isBusy={isStopping} onPress={onStop} style={styles.stop} />
        </Glass>
      )}
      <Glass style={styles.box}>
        <TextInput
          testID="message"
          accessibilityLabel="Message"
          placeholder="Message Skydocked"
          placeholderTextColor={theme.textFaint}
          selectionColor={theme.accentFill}
          keyboardAppearance={theme.isDark ? 'dark' : 'light'}
          value={text}
          onChangeText={(next) => {
            dictation?.dismiss();
            onChangeText(next);
          }}
          onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
          multiline
          style={[styles.input, { color: theme.text }]}
        />
        {dictation && voice.kind !== 'idle' ? (
          <Recording voice={voice} onStop={dictation.stop} onCancel={dictation.cancel} />
        ) : (
          <View style={styles.bar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Model, ${model}`}
              onPress={() => {
                haptics.tap();
                onPickModel();
              }}
              style={({ pressed }) => [styles.model, { backgroundColor: theme.key, opacity: pressed ? 0.7 : 1 }]}
            >
              <Icon name="cpu" size={14} color={theme.textSoft} />
              <Label variant="small" color="textSoft" numberOfLines={1} style={styles.modelName}>
                {model}
              </Label>
              <Icon name="chevron.down" size={10} color={theme.textFaint} />
            </Pressable>
            <View style={styles.actions}>
              {onSendNext && <Button label="Send next" kind="soft" isBusy={sendingNext} onPress={onSendNext} />}
              {dictation && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Dictate"
                  accessibilityHint="Records what you say and types it in the message"
                  onPress={() => {
                    haptics.tap();
                    void dictation.start();
                  }}
                  style={({ pressed }) => [styles.send, { backgroundColor: theme.key, opacity: pressed ? 0.7 : 1 }]}
                >
                  <Icon name="mic.fill" size={18} color={theme.textSoft} />
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send"
                accessibilityState={{ disabled: !isReady }}
                disabled={!isReady}
                onPress={send}
                style={({ pressed }) => [styles.send, { backgroundColor: isReady ? theme.solid : theme.key, opacity: pressed ? 0.75 : 1 }]}
              >
                <Icon name="arrow.up" size={18} color={isReady ? theme.solidText : theme.textFaint} weight="semibold" />
              </Pressable>
            </View>
          </View>
        )}
        {saved !== null && (
          <Label variant="small" color={isSaveFailing ? 'danger' : 'textFaint'} accessibilityRole={isSaveFailing ? 'alert' : undefined} testID="draft-status" style={styles.saved}>
            {saved}
          </Label>
        )}
        {notice !== null && (
          <Pressable accessibilityRole="alert" accessibilityHint="Hides this message" onPress={dictation?.dismiss} style={styles.notice}>
            <Icon name="mic.slash" size={14} color={theme.textSoft} />
            <Label variant="small" color="textSoft" style={styles.grow}>
              {notice}
            </Label>
          </Pressable>
        )}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { gap: space.s, paddingHorizontal: space.m, paddingTop: space.s },
  working: { flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: space.l, paddingRight: 6, paddingVertical: 6 },
  grow: { flex: 1 },
  stop: { minHeight: TOUCH, paddingHorizontal: 20 },
  box: { padding: space.s, gap: space.xs },
  input: { minHeight: TOUCH, maxHeight: 160, paddingHorizontal: space.s, paddingTop: 10, paddingBottom: 6, fontSize: 16, lineHeight: 22 },
  bar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.m },
  model: { minHeight: 36, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.m, borderRadius: radius.round },
  modelName: { flexShrink: 1, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: space.s },
  saved: { paddingHorizontal: space.s, paddingBottom: space.xs },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.s, paddingHorizontal: space.s, paddingBottom: space.xs },
  send: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
});
