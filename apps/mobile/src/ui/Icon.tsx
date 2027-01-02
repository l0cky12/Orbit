import { SymbolView } from 'expo-symbols';
import type { ColorValue } from 'react-native';
import { IS_ANDROID } from '../lib/phone';
import { ANDROID_ICONS, type IconName } from './icon-names';

export type { IconName };

export function Icon({ name, size = 18, color, weight = 'medium' }: { name: IconName; size?: number; color: ColorValue; weight?: 'regular' | 'medium' | 'semibold' }) {
  const android = ANDROID_ICONS[name];
  return <SymbolView name={{ ios: name, android, web: android }} size={size} tintColor={color} {...(!IS_ANDROID && { weight })} style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />;
}
