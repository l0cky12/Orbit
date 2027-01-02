import { Modal, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useStore } from '../state/use-store';
import { openChoice } from './choose';
import { Label } from './Label';
import { radius, space, TOUCH, useTheme } from './theme';

/** Draws the menu of `choose` on Android. */
export function ChoiceHost() {
  const theme = useTheme();
  const { choice } = useStore(openChoice);
  const close = () => openChoice.set({ choice: null });
  const cancel = (choice?.options.length ?? 0) - 1;
  return (
    <Modal visible={choice !== null} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <SafeAreaProvider>
        <Pressable accessible={false} onPress={close} style={styles.shade}>
          <SafeAreaView edges={['bottom']} style={[styles.sheet, { backgroundColor: theme.sky, borderColor: theme.glassEdge }]}>
            {choice?.title && <Label variant="small" color="textSoft" style={styles.title}>{choice.title}</Label>}
            <ScrollView style={styles.list}>
              {choice?.options.map((label, index) => {
                const disabled = choice.disabledButtonIndices?.includes(index) ?? false;
                return (
                  <Pressable
                    key={`${index}${label}`}
                    accessibilityRole="button"
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    onPress={() => {
                      close();
                      if (index !== cancel) choice.onPick(index);
                    }}
                    style={({ pressed }) => [styles.option, { opacity: disabled ? 0.4 : 1, backgroundColor: pressed ? theme.wash : undefined }]}
                  >
                    <Label variant="strong" color={index === cancel ? 'textSoft' : 'text'} numberOfLines={2}>{label}</Label>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SafeAreaView>
        </Pressable>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000080' },
  sheet: { maxHeight: '70%', padding: space.s, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, borderWidth: StyleSheet.hairlineWidth },
  list: { flexGrow: 0 },
  title: { padding: space.l, paddingBottom: space.s },
  option: { minHeight: TOUCH + 8, justifyContent: 'center', paddingHorizontal: space.l, paddingVertical: space.s, borderRadius: radius.chip },
});
