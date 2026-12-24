import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { Label } from './Label';
import { space, TOUCH, useTheme } from './theme';

export function Field({ label, style, ...rest }: TextInputProps & { label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.field}>
      <Label variant="small" color="textSoft">
        {label}
      </Label>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.textFaint}
        selectionColor={theme.accentFill}
        keyboardAppearance={theme.isDark ? 'dark' : 'light'}
        {...rest}
        style={[styles.input, { backgroundColor: theme.wash, borderColor: theme.glassEdge, color: theme.text }, style]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  input: { minHeight: TOUCH + 4, borderRadius: 14, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.m, paddingVertical: space.m, fontSize: 16 },
});
