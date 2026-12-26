import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, TOUCH, useTheme } from '../ui/theme';
import type { Voice } from './dictation';

type Props = { voice: Exclude<Voice, { kind: 'idle' }>; onStop: () => void; onCancel: () => void };

export function Recording({ voice, onStop, onCancel }: Props) {
  const theme = useTheme();
  const canStop = voice.kind === 'listening';
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel recording"
        accessibilityHint="Discards what you said"
        onPress={() => {
          haptics.tap();
          onCancel();
        }}
        style={({ pressed }) => [styles.round, { backgroundColor: theme.key, opacity: pressed ? 0.7 : 1 }]}
      >
        <Icon name="xmark" size={16} color={theme.textSoft} weight="semibold" />
      </Pressable>
      {voice.kind === 'finishing' ? (
        <View style={styles.middle}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Label variant="small" color="textSoft">
            Transcribing
          </Label>
        </View>
      ) : (
        <View testID="waveform" accessible accessibilityLabel="Recording" style={styles.middle}>
          {(voice.kind === 'listening' ? voice.levels : []).map((level, index) => (
            <View key={index} style={[styles.bar, { height: 4 + level * 24, backgroundColor: theme.stop }]} />
          ))}
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop recording"
        accessibilityHint="Types what you said in the message"
        accessibilityState={{ disabled: !canStop }}
        disabled={!canStop}
        onPress={() => {
          haptics.press();
          onStop();
        }}
        style={({ pressed }) => [styles.round, { backgroundColor: theme.stop, opacity: !canStop ? 0.4 : pressed ? 0.75 : 1 }]}
      >
        <Icon name="stop.fill" size={16} color="#ffffff" weight="semibold" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  round: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  middle: { flex: 1, height: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  bar: { width: 3, borderRadius: 2 },
});
