import { StyleSheet, View } from 'react-native';
import { Label } from '../ui/Label';
import { LongMarkdown } from '../ui/LongText';
import { space, useTheme } from '../ui/theme';
import { initialOf, tintIndex } from './room';

const SIZE = 28;

/** The phone does not know the avatars of the Bots, so a Bot is a tinted initial. */
export function BotAvatar({ name, tintKey = name }: { name: string; tintKey?: string }) {
  const theme = useTheme();
  const tints = [
    [theme.pick, theme.accent],
    [theme.goodFill, theme.good],
    [theme.warnFill, theme.warn],
    [theme.dangerFill, theme.danger],
  ] as const;
  const [fill, ink] = tints[tintIndex(tintKey, tints.length)] ?? tints[0];
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.avatar, { backgroundColor: fill }]}>
      <Label variant="small" style={{ color: ink, fontWeight: '700' }}>
        {initialOf(name)}
      </Label>
    </View>
  );
}

export function TeammateMessage({ name, text, tintKey }: { name: string; text: string; tintKey?: string }) {
  return (
    <View style={styles.row}>
      <BotAvatar name={name} {...(tintKey !== undefined && { tintKey })} />
      <View style={styles.body}>
        <Label variant="small" color="textSoft" numberOfLines={1} style={styles.name}>
          {name}
        </Label>
        <LongMarkdown text={text} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.s, maxWidth: '92%', alignSelf: 'flex-start' },
  avatar: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  body: { flexShrink: 1, gap: 2 },
  name: { fontWeight: '600' },
});
