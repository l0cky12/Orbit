import { requireOptionalNativeModule } from 'expo';
import { useCallback, useState } from 'react';
import { Alert, AppState, Platform, Pressable, StyleSheet, View } from 'react-native';
import type { Chat } from '../state/chat';
import { createStore } from '../state/store';
import { useFocusedEffect } from '../state/use-focused-effect';
import { useStore } from '../state/use-store';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { radius, space, TOUCH, useTheme } from '../ui/theme';
import { createCall, type CallAudio } from './call';
import { speech } from './speech';
import { IS_ANDROID, PHONE } from '../lib/phone';

const audio = requireOptionalNativeModule<CallAudio>('LocalCall');
/** False where the native call module is missing, and on an Android that cannot give the audio of a call to a recognizer on the phone. */
export const canCall = audio !== null && speech !== null && (!IS_ANDROID || Number(Platform.Version) >= 33);
const idle = createStore({ active: false, status: '', notice: null as string | null });

export function useLocalCall(chat: Chat) {
  const [call] = useState(() => audio && speech && createCall(audio, speech.requestPermission, chat));
  const state = useStore(call?.store ?? idle);
  useFocusedEffect(useCallback(() => {
    const listener = AppState.addEventListener('change', next => {
      if (next === 'background') call?.background();
    });
    return () => { listener.remove(); call?.end(); };
  }, [call]));
  return { call, state };
}

export function CallButton({ start, disabled }: { start: (test: boolean) => void; disabled: boolean }) {
  const theme = useTheme();
  const choose = () => Alert.alert(
    'Start a voice call?',
    `Audio stays on this ${PHONE}. A call automatically sends recognized text to this chat and its selected model. Replies play aloud. The local test sends nothing.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Local audio test', onPress: () => start(true) },
      { text: 'Start call', onPress: () => start(false) },
    ],
  );
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Voice call" disabled={disabled} onPress={choose}
      style={[styles.round, { backgroundColor: theme.key, opacity: disabled ? 0.4 : 1 }]}>
      <Icon name="phone.fill" color={theme.textSoft} />
    </Pressable>
  );
}

export function CallControls({ status, hangUp }: { status: string; hangUp: () => void }) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <Label variant="small" color="textSoft" accessibilityLiveRegion="polite" style={styles.status}>{status}</Label>
      <Pressable accessibilityRole="button" accessibilityLabel="Hang up" onPress={hangUp} style={[styles.round, { backgroundColor: theme.stop }]}>
        <Icon name="phone.down.fill" color="#ffffff" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  status: { flex: 1 },
  round: { width: TOUCH, height: TOUCH, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
});
