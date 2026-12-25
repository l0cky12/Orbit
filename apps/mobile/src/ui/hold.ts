import { Keyboard } from 'react-native';

export type Hold = { onLongPress?: (() => void) | undefined };

export const holdProps = (onLongPress: Hold['onLongPress']) => ({
  onPress: Keyboard.dismiss,
  ...(onLongPress && {
    onLongPress,
    accessibilityActions: [{ name: 'menu', label: 'Message actions' }],
    onAccessibilityAction: onLongPress,
  }),
});
