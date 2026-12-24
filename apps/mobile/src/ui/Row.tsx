import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { Label } from './Label';
import { radius, space, TOUCH, useTheme } from './theme';

type Tone = 'good' | 'warn' | 'danger' | 'accent' | 'quiet';

export function Chip({ text, tone = 'quiet' }: { text: string; tone?: Tone }) {
  const theme = useTheme();
  const [fill, ink] = {
    good: [theme.goodFill, theme.good],
    warn: [theme.warnFill, theme.warn],
    danger: [theme.dangerFill, theme.danger],
    accent: [theme.pick, theme.accent],
    quiet: [theme.wash, theme.textSoft],
  }[tone] as [string, string];
  return (
    <View style={[styles.chip, { backgroundColor: fill }]}>
      <Label variant="small" numberOfLines={1} style={{ color: ink, fontWeight: '600' }}>
        {text}
      </Label>
    </View>
  );
}

type RowProps = { icon?: IconName; title: string; detail?: string | undefined; end?: ReactNode; onPress?: () => void; isPicked?: boolean };

export function Row({ icon, title, detail, end, onPress, isPicked }: RowProps) {
  const theme = useTheme();
  return (
    <Pressable
      disabled={!onPress}
      {...(onPress && { accessibilityRole: 'button' as const })}
      {...(isPicked !== undefined && { accessibilityState: { selected: isPicked } })}
      onPress={() => {
        haptics.tap();
        onPress?.();
      }}
      style={({ pressed }) => [styles.row, (pressed || isPicked) && { backgroundColor: isPicked ? theme.pick : theme.wash }]}
    >
      {icon && (
        <View style={[styles.icon, { backgroundColor: theme.key }]}>
          <Icon name={icon} size={17} color={theme.text} />
        </View>
      )}
      <View style={styles.words}>
        <Label variant="strong" numberOfLines={2}>
          {title}
        </Label>
        {detail && (
          <Label variant="small" color="textSoft" numberOfLines={3}>
            {detail}
          </Label>
        )}
      </View>
      {end ?? (onPress && isPicked === undefined ? <Icon name="chevron.right" size={13} color={theme.textFaint} /> : null)}
      {isPicked && <Icon name="checkmark" size={15} color={theme.accent} weight="semibold" />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.round, alignSelf: 'flex-start', maxWidth: 200 },
  row: { minHeight: TOUCH + 12, flexDirection: 'row', alignItems: 'center', gap: space.m, paddingHorizontal: space.s, paddingVertical: space.s, marginHorizontal: -space.s, borderRadius: 16, borderCurve: 'continuous' },
  icon: { width: 36, height: 36, borderRadius: 12, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
});
