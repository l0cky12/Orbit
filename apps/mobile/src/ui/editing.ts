import { useNavigation, type Href } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';
import { problemText } from '../api/client';
import { useLeave } from './BackButton';
import { haptics } from './haptics';

/** The editor stays busy until it closes on success. */
export function useSave() {
  const [isSaving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async <T>(work: () => Promise<T>, onDone: (result: T) => void) => {
    setSaving(true);
    setProblem(null);
    try {
      const result = await work();
      haptics.good();
      onDone(result);
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
      setSaving(false);
    }
  };
  return { isSaving, problem, save };
}

export const confirmDiscard = (onDiscard: () => void) =>
  Alert.alert('Discard your changes?', 'What you typed is not saved.', [
    { text: 'Keep editing', style: 'cancel' },
    { text: 'Discard', style: 'destructive', onPress: onDiscard },
  ]);

export function useRemove(fallback: Href) {
  const navigation = useNavigation();
  const leave = useLeave(fallback);
  const remove = async (work: () => Promise<unknown>, setBusy: (isBusy: boolean) => void) => {
    setBusy(true);
    try {
      await work();
      haptics.good();
      if (navigation.isFocused()) leave();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(failure));
      setBusy(false);
    }
  };
  return { leave, remove };
}
