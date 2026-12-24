import { useIsFocused } from 'expo-router';
import { useEffect, type EffectCallback } from 'react';

/**
 * Runs `effect` while the screen is in view. `effect` must be stable. Expo Router's own `useFocusEffect` never runs on the
 * first screen behind a `Stack.Protected` guard that opens while the app runs, so the chat list stayed empty after Connect.
 */
export function useFocusedEffect(effect: EffectCallback) {
  const isFocused = useIsFocused();
  useEffect(() => (isFocused ? effect() : undefined), [isFocused, effect]);
}
