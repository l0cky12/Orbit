import type { NativeScrollEvent } from 'react-native';

const NEAR_END = 120;
type Place = Pick<NativeScrollEvent, 'contentOffset' | 'contentSize' | 'layoutMeasurement'>;

/**
 * Whether a conversation stays at its newest message as it grows. It stops when you scroll up, and starts again when you come back to the
 * end. The app itself only scrolls down, so a list that is behind but moving down is still on its way to the end.
 */
export function createEndFollower() {
  let isFollowing = true;
  let lastY = 0;
  return {
    isFollowing: () => isFollowing,
    follow() {
      isFollowing = true;
    },
    scrolled({ contentOffset: { y }, contentSize, layoutMeasurement }: Place) {
      if (y + layoutMeasurement.height > contentSize.height - NEAR_END) isFollowing = true;
      else if (y < lastY) isFollowing = false;
      lastY = y;
    },
  };
}
