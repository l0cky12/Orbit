import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { choose } from '../ui/choose';
import { haptics } from '../ui/haptics';
import { Icon, type IconName } from '../ui/Icon';
import { usePalette } from './palette';

const MORE = [
  { name: 'routines', title: 'Routines' },
  { name: 'memory', title: 'Memory' },
  { name: 'skills', title: 'Skills' },
] as const;
const MAX_SCALE = 1.25;

type SideProps = { icon: IconName; title: string; label?: string; isOn: boolean; onPress: () => void };

function Side({ icon, title, label = title, isOn, onPress }: SideProps) {
  const colors = usePalette();
  const color = isOn ? colors.accentText : colors.textSoft;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: isOn }} onPress={onPress} style={({ pressed }) => [styles.side, pressed && styles.pressed]}>
      <Icon name={icon} size={24} color={color} />
      <Text maxFontSizeMultiplier={MAX_SCALE} style={[styles.label, { color }]}>{title}</Text>
    </Pressable>
  );
}

/** Settings, Chat and More. `waiting` is how many Bots and rooms need the user. */
export function BottomBar({ state, navigateToTab, insets, waiting }: BottomTabBarProps & { waiting: number }) {
  const colors = usePalette();
  const here = state.routes[state.index]!.name;
  const go = (name: string) => {
    haptics.tap();
    navigateToTab(state.routes.find((route) => route.name === name)!.key);
  };
  const more = MORE.find(({ name }) => name === here);
  const openMore = () => {
    haptics.tap();
    choose({ options: [...MORE.map(({ title }) => title), 'Cancel'], onPick: (index) => go(MORE[index]!.name) });
  };
  const isChat = here === 'index';
  const [fill, ink] = isChat ? [colors.accentFill, '#FFFFFF'] : [colors.text, colors.bar];
  const [badgeFill, badgeInk] = isChat ? [colors.text, colors.bar] : [colors.accentFill, '#FFFFFF'];

  return (
    <View style={[styles.bar, { backgroundColor: colors.bar, borderColor: colors.pickedEdge, paddingBottom: Math.max(insets.bottom, 6) }]}>
      <Side icon="gearshape" title="Settings" isOn={here === 'settings'} onPress={() => go('settings')} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={waiting > 0 ? `Chat, ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : 'Chat'}
        accessibilityState={{ selected: isChat }}
        onPress={() => go('index')}
        style={({ pressed }) => [styles.chat, { backgroundColor: fill }, pressed && styles.pressed]}
      >
        <Icon name="bubble.left" size={24} color={ink} />
        <Text maxFontSizeMultiplier={MAX_SCALE} style={[styles.label, { color: ink }]}>Chat</Text>
        {waiting > 0 && (
          <View style={[styles.badge, { backgroundColor: badgeFill, borderColor: colors.bar }]}>
            <Text allowFontScaling={false} style={[styles.count, { color: badgeInk }]}>{waiting > 99 ? '99+' : waiting}</Text>
          </View>
        )}
      </Pressable>
      <Side icon="ellipsis" title="More" label={more ? `More, ${more.title}` : 'More'} isOn={more !== undefined} onPress={openMore} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingTop: 6, paddingHorizontal: 14, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  side: { flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 3 },
  chat: { width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center', gap: 1 },
  pressed: { opacity: 0.6 },
  label: { fontSize: 12, fontWeight: '600' },
  badge: { position: 'absolute', top: -4, right: -4, minWidth: 22, height: 22, borderRadius: 11, borderWidth: 2, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 11, lineHeight: 14, fontWeight: '700' },
});
