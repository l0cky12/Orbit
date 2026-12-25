import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from './haptics';
import { Label } from './Label';
import { radius, space, TOUCH, useTheme } from './theme';

/** `name` is what VoiceOver says for a short label. */
export type Choice<T> = { value: T; label: string; name?: string };
type Props<T> = { options: readonly Choice<T>[]; chosen: readonly T[]; disabled?: boolean; onPick: (value: T) => void };

export function Choices<T extends string | number>({ options, chosen, disabled = false, onPick }: Props<T>) {
  const theme = useTheme();
  return (
    <View style={styles.choices}>
      {options.map(({ value, label, name = label }) => {
        const isChosen = chosen.includes(value);
        return (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityState={{ selected: isChosen, disabled }}
            disabled={disabled}
            onPress={() => {
              haptics.tap();
              onPick(value);
            }}
            style={({ pressed }) => [styles.choice, { backgroundColor: isChosen ? theme.solid : theme.key, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 }]}
          >
            <Label variant="small" style={[styles.text, { color: isChosen ? theme.solidText : theme.text }]}>
              {label}
            </Label>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  choice: { minHeight: TOUCH, minWidth: TOUCH, paddingHorizontal: space.m, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  text: { fontWeight: '600' },
});
