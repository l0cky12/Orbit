import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Glass } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, TOUCH, useTheme } from '../ui/theme';
import type { Member } from './schema';

type Props = { text: string; onChangeText: (text: string) => void; onMention: (name: string) => void; onSend: () => void; isSending: boolean; members: readonly Member[]; saved: string | null; isSaveFailing: boolean };

export function RoomComposer({ text, onChangeText, onMention, onSend, isSending, members, saved, isSaveFailing }: Props) {
  const theme = useTheme();
  const isReady = text.trim() !== '' && !isSending;
  return (
    <View style={styles.dock}>
      <Glass style={styles.box}>
        {members.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.chips}>
            {members.map(({ id, name }) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={`Mention ${name}`}
                hitSlop={4}
                onPress={() => {
                  haptics.tap();
                  onMention(name);
                }}
                style={({ pressed }) => [styles.chip, { backgroundColor: theme.key, opacity: pressed ? 0.7 : 1 }]}
              >
                <Label variant="small" numberOfLines={1} style={styles.chipText}>
                  {`@${name}`}
                </Label>
              </Pressable>
            ))}
          </ScrollView>
        )}
        <View style={styles.line}>
          <TextInput
            testID="room-message"
            accessibilityLabel="Message"
            placeholder={`Message ${members[0]?.name ?? 'the room'}, or @ a Bot`}
            placeholderTextColor={theme.textFaint}
            selectionColor={theme.accentFill}
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            value={text}
            onChangeText={onChangeText}
            multiline
            style={[styles.input, { color: theme.text }]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled: !isReady, busy: isSending }}
            disabled={!isReady}
            onPress={() => {
              haptics.press();
              onSend();
            }}
            style={({ pressed }) => [styles.send, { backgroundColor: isReady ? theme.solid : theme.key, opacity: pressed ? 0.75 : 1 }]}
          >
            <Icon name="arrow.up" size={18} color={isReady ? theme.solidText : theme.textFaint} weight="semibold" />
          </Pressable>
        </View>
        {saved !== null && (
          <Label variant="small" color={isSaveFailing ? 'danger' : 'textFaint'} accessibilityRole={isSaveFailing ? 'alert' : undefined} testID="draft-status" style={styles.saved}>
            {saved}
          </Label>
        )}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingHorizontal: space.m, paddingTop: space.s },
  box: { padding: space.s, gap: space.xs },
  saved: { paddingHorizontal: space.s, paddingBottom: space.xs },
  chips: { gap: space.s, paddingHorizontal: space.xs, paddingVertical: 4 },
  chip: { minHeight: 36, maxWidth: 200, justifyContent: 'center', paddingHorizontal: space.m, borderRadius: radius.round },
  chipText: { fontWeight: '600' },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: space.s },
  input: { flex: 1, minHeight: TOUCH, maxHeight: 160, paddingHorizontal: space.s, paddingTop: 10, paddingBottom: 6, fontSize: 16, lineHeight: 22 },
  send: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
});
