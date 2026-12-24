import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { radius, useTheme } from './theme';

const hasLiquidGlass = isLiquidGlassAvailable();

/** Real glass for the few surfaces that float over content. iOS 26 draws Liquid Glass, and earlier versions get a blur. */
export function Glass({ style, children, isInteractive = false }: { style?: StyleProp<ViewStyle>; children?: ReactNode; isInteractive?: boolean }) {
  const theme = useTheme();
  if (hasLiquidGlass) {
    return (
      <GlassView isInteractive={isInteractive} colorScheme={theme.isDark ? 'dark' : 'light'} style={[styles.shape, style]}>
        {children}
      </GlassView>
    );
  }
  return (
    <View style={[styles.shape, styles.clipped, { borderColor: theme.glassEdge }, style]}>
      <BlurView tint={theme.isDark ? 'dark' : 'light'} intensity={60} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.glass }]} />
      {children}
    </View>
  );
}

/** A card in a list. It is only tinted, because many blurred views at once make scrolling slow. */
export function Card({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.glass, borderColor: theme.glassEdge }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  shape: { borderRadius: radius.card, borderCurve: 'continuous' },
  clipped: { overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  card: { borderRadius: radius.card, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 8 },
});
