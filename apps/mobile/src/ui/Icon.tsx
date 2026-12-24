import { SymbolView, type SFSymbol } from 'expo-symbols';
import type { ColorValue } from 'react-native';

export type IconName = SFSymbol;

export function Icon({ name, size = 18, color, weight = 'medium' }: { name: IconName; size?: number; color: ColorValue; weight?: 'regular' | 'medium' | 'semibold' }) {
  return <SymbolView name={name} size={size} tintColor={color} weight={weight} style={{ width: size, height: size }} accessibilityElementsHidden />;
}
