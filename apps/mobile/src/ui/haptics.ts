import * as Haptics from 'expo-haptics';

const quietly = (work: Promise<void>) => void work.catch(() => {});

export const haptics = {
  tap: () => quietly(Haptics.selectionAsync()),
  light: () => quietly(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  press: () => quietly(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  stop: () => quietly(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)),
  good: () => quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  attention: () => quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  bad: () => quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
