import { StyleSheet, View } from 'react-native';
import type { Offline } from '../state/connection';
import { Button } from './Button';
import { Glass } from './Glass';
import { Icon } from './Icon';
import { Label } from './Label';
import { radius, space, useTheme } from './theme';
import { PHONE } from '../lib/phone';

const SAYS = {
  home: {
    title: 'Cannot reach Skydocked Cloud',
    text: `Check your internet connection. What you type is kept on this ${PHONE} until it can be sent.`,
  },
  unreachable: {
    title: 'Cannot reach your computer',
    text: `Check that Tailscale is on, on this ${PHONE} and on the computer, that the computer is awake, and that the Skydocked relay runs on it.`,
  },
  stopped: {
    title: 'Skydocked is not running',
    text: 'The relay on your computer answered, but Skydocked did not. Start Skydocked on the computer.',
  },
} satisfies Record<Offline['cause'], { title: string; text: string }>;

export function OfflineBanner({ reach, onRetry }: { reach: Offline; onRetry: () => void }) {
  const theme = useTheme();
  const { title, text } = SAYS[reach.cause];
  return (
    <Glass>
      <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: theme.warnFill }]}>
        <View style={styles.head}>
          <Icon name="wifi.exclamationmark" size={20} color={theme.warn} />
          <Label variant="strong" style={styles.title}>
            {title}
          </Label>
        </View>
        <Label variant="small" color="textSoft">
          {`${text} The app keeps trying by itself.`}
        </Label>
        <Button label={reach.isChecking ? 'Checking' : 'Retry'} kind="soft" isBusy={reach.isChecking} onPress={onRetry} style={styles.retry} />
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  banner: { gap: space.s, padding: space.l, borderRadius: radius.card, borderCurve: 'continuous' },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  title: { flex: 1 },
  retry: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 18 },
});
