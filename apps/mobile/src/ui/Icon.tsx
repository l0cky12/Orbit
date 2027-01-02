import { SymbolView } from 'expo-symbols';
import { useWindowDimensions, type ColorValue } from 'react-native';
import { IS_ANDROID } from '../lib/phone';
import { ANDROID_ICONS, type IconName } from './icon-names';

export type { IconName };

export function Icon({ name, size = 18, color, weight = 'medium' }: { name: IconName; size?: number; color: ColorValue; weight?: 'regular' | 'medium' | 'semibold' }) {
  const android = ANDROID_ICONS[name];
  // On Android the symbol is text, so a large text size makes it bigger than its box, which cuts it off.
  const drawn = IS_ANDROID ? size / useWindowDimensions().fontScale : size;
  return <SymbolView name={{ ios: name, android, web: android }} size={drawn} tintColor={color} {...(!IS_ANDROID && { weight })} style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />;
}
