import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { Label } from './Label';
import { radius, space, useTheme } from './theme';

/** Floats over the bottom of whatever is above it, and takes no space. */
export function Toast({ text }: { text: string | null }) {
  const theme = useTheme();
  return (
    <View style={styles.anchor} pointerEvents="none">
      {text !== null && (
        <Animated.View key={text} entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)} style={[styles.pill, { backgroundColor: theme.solid }]}>
          <Label variant="small" color="solidText" style={styles.text}>
            {text}
          </Label>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { height: 0, zIndex: 1 },
  pill: { position: 'absolute', bottom: space.m, alignSelf: 'center', paddingHorizontal: space.l, paddingVertical: space.s, borderRadius: radius.round },
  text: { fontWeight: '600' },
});
