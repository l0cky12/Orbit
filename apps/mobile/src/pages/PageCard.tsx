import { useContext } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, useTheme } from '../ui/theme';
import type { PageCall } from './calls';
import { OpenPage } from './viewer';

export function PageCard({ change, page: { id, title, version } }: Required<PageCall>) {
  const theme = useTheme();
  const openPage = useContext(OpenPage);
  const detail = `${change === 'created' ? 'Page created' : 'Page updated'} · Version ${version}`;
  return (
    <Pressable
      testID="page-card"
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${detail}`}
      accessibilityHint="Opens the Page below the chat"
      onPress={() => {
        haptics.tap();
        openPage(id);
      }}
      style={({ pressed }) => [styles.card, { backgroundColor: theme.wash, borderColor: theme.glassEdge, opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={[styles.icon, { backgroundColor: theme.pick }]}>
        <Icon name="doc.richtext" size={20} color={theme.accent} />
      </View>
      <View style={styles.words}>
        <Label variant="strong" numberOfLines={2}>
          {title}
        </Label>
        <Label variant="small" color="textSoft">
          {detail}
        </Label>
      </View>
      <Icon name="chevron.right" size={13} color={theme.textFaint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: space.m, padding: space.m, borderRadius: radius.bubble, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  icon: { width: 44, height: 44, borderRadius: 13, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
});
