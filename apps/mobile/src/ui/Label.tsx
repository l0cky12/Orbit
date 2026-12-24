import { Platform, Text, type TextProps, type TextStyle } from 'react-native';
import { useTheme, type Theme } from './theme';

const variants = {
  title: { fontSize: 32, lineHeight: 38, fontWeight: '700', letterSpacing: -0.6 },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3 },
  strong: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.1 },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 13, lineHeight: 18 },
  mono: { fontSize: 13, lineHeight: 19, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
} satisfies Record<string, TextStyle>;

export type LabelProps = TextProps & { variant?: keyof typeof variants; color?: { [K in keyof Theme]: Theme[K] extends string ? K : never }[keyof Theme] };

export function Label({ variant = 'body', color = 'text', style, ...rest }: LabelProps) {
  const theme = useTheme();
  return <Text {...rest} style={[variants[variant], { color: theme[color] }, style]} />;
}
