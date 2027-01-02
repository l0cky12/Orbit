import { ActionSheetIOS, type ActionSheetIOSOptions } from 'react-native';
import { IS_ANDROID } from '../lib/phone';
import { createStore } from '../state/store';

/** The last option is always Cancel, and `onPick` does not run for it. */
export type Choice = Pick<ActionSheetIOSOptions, 'options' | 'title' | 'disabledButtonIndices'> & { onPick: (index: number) => void };

/** The choice that is open on Android, which has no action sheet of its own. `ChoiceHost` draws it. */
export const openChoice = createStore<{ choice: Choice | null }>({ choice: null });

export function choose(choice: Choice) {
  if (IS_ANDROID) return openChoice.set({ choice });
  const { onPick, ...options } = choice;
  ActionSheetIOS.showActionSheetWithOptions({ ...options, cancelButtonIndex: options.options.length - 1 }, (index) => index < options.options.length - 1 && onPick(index));
}
