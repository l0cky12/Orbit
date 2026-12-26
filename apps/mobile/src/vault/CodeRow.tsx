import * as Clipboard from 'expo-clipboard';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { problemText } from '../api/client';
import { useFocusedEffect } from '../state/use-focused-effect';
import { Button } from '../ui/Button';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { space, useTheme } from '../ui/theme';
import { codeText } from './entries';
import { useVault } from './use-vault';

const TICK_MS = 500;
const RETRY_MS = 5_000;

type Shown = { code: string; period: number; endsAt: number };

/** Asks for each code once and counts down on the phone, and only while the screen is in view. */
function useCode(id: string) {
  const vault = useVault();
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  useFocusedEffect(
    useCallback(() => {
      let isGone = false;
      let endsAt = 0;
      let isAsking = false;
      const ask = async () => {
        isAsking = true;
        try {
          const { code, period, secondsLeft } = await vault.code(id);
          if (isGone) return;
          endsAt = Date.now() + secondsLeft * 1_000;
          setShown({ code, period, endsAt });
          setProblem(null);
        } catch (error) {
          if (isGone) return;
          endsAt = Date.now() + RETRY_MS;
          setShown(null);
          setProblem(problemText(error));
        } finally {
          isAsking = false;
        }
      };
      const tick = () => {
        setNow(Date.now());
        if (!isAsking && Date.now() >= endsAt) void ask();
      };
      tick();
      const timer = setInterval(tick, TICK_MS);
      return () => {
        isGone = true;
        clearInterval(timer);
        setShown(null);
      };
    }, [vault, id]),
  );
  return { shown, problem, left: shown ? Math.max(0, Math.ceil((shown.endsAt - now) / 1_000)) : 0 };
}

export function CodeRow({ id }: { id: string }) {
  const theme = useTheme();
  const { shown, problem, left } = useCode(id);
  const [copied, setCopied] = useState('');
  if (problem !== null) {
    return (
      <Label variant="small" color="danger">
        {problem}
      </Label>
    );
  }
  const isCopied = shown !== null && copied === shown.code;
  const copy = async (code: string) => {
    await Clipboard.setStringAsync(code);
    haptics.good();
    setCopied(code);
  };
  return (
    <View style={[styles.box, { backgroundColor: theme.wash }]}>
      <View style={styles.words} accessible accessibilityLabel={shown ? `2FA code ${[...shown.code].join(' ')}, ${left} seconds left` : 'Loading the 2FA code'}>
        <Label style={styles.code}>{shown ? codeText(shown.code) : '--- ---'}</Label>
        <Label variant="small" color={left <= 5 ? 'warn' : 'textSoft'} style={styles.left}>
          {shown ? `${left} s left` : 'Loading'}
        </Label>
      </View>
      <Button label={isCopied ? 'Copied' : 'Copy'} icon={isCopied ? 'checkmark' : 'doc.on.doc'} kind="soft" feel="tap" disabled={!shown} onPress={() => shown && void copy(shown.code)} style={styles.copy} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: space.m, padding: space.m, borderRadius: 16, borderCurve: 'continuous' },
  words: { flex: 1 },
  code: { fontSize: 26, lineHeight: 32, fontWeight: '600', fontVariant: ['tabular-nums'], letterSpacing: 1 },
  left: { fontVariant: ['tabular-nums'] },
  copy: { minHeight: 44, paddingHorizontal: space.l },
});
