import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useTheme } from './theme';

export function Sky({ children }: { children: ReactNode }) {
  const { sky, glowLow, glowHigh } = useTheme();
  const glow = `radial-gradient(ellipse at 8% 83%, ${glowLow}, transparent 55%), radial-gradient(ellipse at 85% 28%, ${glowHigh}, transparent 55%)`;
  return <View style={{ flex: 1, backgroundColor: sky, experimental_backgroundImage: glow }}>{children}</View>;
}
