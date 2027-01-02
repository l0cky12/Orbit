import type { ReactNode } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { IS_ANDROID } from '../lib/phone';

/** Keeps the focused field above the keyboard on Android. On iOS the scroll view does this itself with `automaticallyAdjustKeyboardInsets`. */
export function KeyboardRoom({ children }: { children: ReactNode }) {
  if (!IS_ANDROID) return children;
  return <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>{children}</KeyboardAvoidingView>;
}
