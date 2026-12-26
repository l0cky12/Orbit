import { useState } from 'react';
import { Pressable, StyleSheet, View, type TextInputProps } from 'react-native';
import { Field } from '../ui/Field';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { space, TOUCH } from '../ui/theme';

type Props = Pick<TextInputProps, 'value' | 'onChangeText' | 'placeholder' | 'editable' | 'keyboardType' | 'autoCapitalize' | 'testID'> & { label: string; isSecret?: boolean };

/** iOS must not offer to keep what is typed here in its own password store, so the field never says that it holds a password. */
export function VaultField({ label, isSecret = false, ...rest }: Props) {
  const [isShown, setShown] = useState(false);
  return (
    <View style={styles.row}>
      <View style={styles.grow}>
        <Field label={label} secureTextEntry={isSecret && !isShown} autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="off" textContentType="none" {...rest} />
      </View>
      {isSecret && rest.value !== '' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${isShown ? 'Hide' : 'Show'} ${label}`}
          onPress={() => {
            haptics.tap();
            setShown(!isShown);
          }}
          style={styles.reveal}
        >
          <Label variant="small" color="accent" style={styles.word}>
            {isShown ? 'Hide' : 'Show'}
          </Label>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: space.s },
  grow: { flex: 1 },
  reveal: { minWidth: TOUCH, minHeight: TOUCH + 4, alignItems: 'center', justifyContent: 'center' },
  word: { fontWeight: '600' },
});
