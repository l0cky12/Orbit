import { StyleSheet, View } from 'react-native';
import { Label } from './Label';
import { space } from './theme';

/** A name on the left and its value on the right. */
export function Fact({ name, value }: { name: string; value: string }) {
  return (
    <View style={styles.fact} accessible accessibilityLabel={`${name}, ${value}`}>
      <Label color="textSoft" style={styles.name}>{name}</Label>
      <Label style={styles.value} selectable>{value}</Label>
    </View>
  );
}

const styles = StyleSheet.create({
  fact: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.l },
  name: { flexShrink: 1 },
  value: { flexShrink: 1, textAlign: 'right' },
});
