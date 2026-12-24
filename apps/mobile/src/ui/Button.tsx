import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Glass } from './Glass';
import { haptics } from './haptics';
import { Icon, type IconName } from './Icon';
import { Label } from './Label';
import { radius, space, TOUCH, useTheme } from './theme';

type Common = { onPress: () => void; disabled?: boolean; feel?: keyof typeof haptics; style?: StyleProp<ViewStyle> };
type ButtonProps = Common & { label: string; icon?: IconName; kind?: 'solid' | 'soft' | 'danger' | 'stop'; isBusy?: boolean };

export function Button({ label, icon, kind = 'solid', isBusy = false, disabled = false, feel = 'press', onPress, style }: ButtonProps) {
  const theme = useTheme();
  const [fill, ink] = {
    solid: [theme.solid, theme.solidText],
    soft: [theme.key, theme.text],
    danger: [theme.dangerFill, theme.danger],
    stop: [theme.stop, '#ffffff'],
  }[kind] as [string, string];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || isBusy, busy: isBusy }}
      disabled={disabled || isBusy}
      onPress={() => {
        haptics[feel]();
        onPress();
      }}
      style={({ pressed }) => [styles.button, { backgroundColor: fill, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 }, style]}
    >
      {isBusy ? <ActivityIndicator size="small" color={ink} /> : icon && <Icon name={icon} size={16} color={ink} weight="semibold" />}
      <Label variant="strong" numberOfLines={1} style={{ color: ink }}>
        {label}
      </Label>
    </Pressable>
  );
}

type IconButtonProps = Common & { icon: IconName; label: string; badge?: number };

export function IconButton({ icon, label, badge = 0, disabled = false, feel = 'tap', onPress, style }: IconButtonProps) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label}, ${badge}` : label}
      disabled={disabled}
      hitSlop={4}
      onPress={() => {
        haptics[feel]();
        onPress();
      }}
      style={({ pressed }) => [{ opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }, style]}
    >
      <Glass isInteractive style={styles.round}>
        <Icon name={icon} size={19} color={theme.text} />
      </Glass>
      {badge > 0 && (
        <View style={[styles.badge, { backgroundColor: theme.accentFill }]}>
          <Label variant="small" style={styles.badgeText}>
            {badge > 99 ? '99+' : badge}
          </Label>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 50, paddingHorizontal: space.xl, borderRadius: radius.round, flexDirection: 'row', gap: space.s, alignItems: 'center', justifyContent: 'center' },
  round: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#ffffff', fontSize: 11, lineHeight: 14, fontWeight: '700' },
});
