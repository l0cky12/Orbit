import { StyleSheet, View } from 'react-native';
import { Label } from './Label';
import { radius, space, useTheme } from './theme';

export function Toast({ text, top }: { text: string; top: number }) {
  const theme = useTheme();
  return (
    <View style={[styles.pill, { top, backgroundColor: theme.solid }]}>
      <Label variant="small" color="solidText" style={styles.text}>
        {text}
      </Label>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { position: 'absolute', alignSelf: 'center', paddingHorizontal: space.l, paddingVertical: space.s, borderRadius: radius.round },
  text: { fontWeight: '600' },
});
