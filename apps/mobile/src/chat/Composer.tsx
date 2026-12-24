import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Button } from '../ui/Button';
import { Glass } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, TOUCH, useTheme } from '../ui/theme';

type Props = {
  draft: string;
  model: string;
  status: string | null;
  isStopping: boolean;
  canSend: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onPickModel: () => void;
};

export function Composer({ draft, model, status, isStopping, canSend, onSend, onStop, onPickModel }: Props) {
  const theme = useTheme();
  const [text, setText] = useState(draft);
  const isReady = canSend && text.trim() !== '';

  const send = () => {
    haptics.press();
    onSend(text);
    setText('');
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
          placeholder="Message Orbit"
          placeholderTextColor={theme.textFaint}
          selectionColor={theme.accentFill}
          keyboardAppearance={theme.isDark ? 'dark' : 'light'}
          value={text}
          onChangeText={setText}
          multiline
          style={[styles.input, { color: theme.text }]}
        />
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
  send: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
});
