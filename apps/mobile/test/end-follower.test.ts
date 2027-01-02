import { expect, test } from 'vitest';
import { createEndFollower } from '../src/state/end-follower';

const at = (y: number, height: number) => ({ contentOffset: { x: 0, y }, contentSize: { width: 400, height }, layoutMeasurement: { width: 400, height: 800 } });

test('a conversation keeps following while the app itself scrolls down to a long new message', () => {
  const end = createEndFollower();
  end.scrolled(at(1200, 2000));
  // A small touch at the end.
  end.scrolled(at(1180, 2000));
  end.scrolled(at(1200, 2000));
  // 400 points arrive at once, and the list moves there in steps.
  for (const y of [1210, 1300, 1450, 1600]) {
    end.scrolled(at(y, 2400));
    expect(end.isFollowing()).toBe(true);
  }
});

test('scrolling up stops it, and coming back to the end or sending a message starts it again', () => {
  const end = createEndFollower();
  end.scrolled(at(1200, 2000));
  end.scrolled(at(900, 2000));
  expect(end.isFollowing()).toBe(false);
  end.scrolled(at(950, 2000));
  expect(end.isFollowing()).toBe(false);
  end.scrolled(at(1150, 2000));
  expect(end.isFollowing()).toBe(true);
  end.scrolled(at(600, 2000));
  end.follow();
  expect(end.isFollowing()).toBe(true);
});
