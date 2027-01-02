import type { ComponentProps } from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BottomBar } from '../src/bots/BottomBar';

const { choose } = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  View: 'View', Text: 'Text', Pressable: 'Pressable',
}));
vi.mock('../src/ui/choose', () => ({ choose }));
vi.mock('../src/ui/haptics', () => ({ haptics: { tap: () => {} } }));
vi.mock('../src/ui/Icon', () => ({ Icon: 'Icon' }));

const routes = ['index', 'settings', 'routines', 'memory', 'skills'].map((name) => ({ name, key: `${name}-key` }));
const navigateToTab = vi.fn();
let root: ReturnType<typeof createRoot>;

const show = (here: string, waiting = 0) => {
  const props = { state: { routes, index: routes.findIndex(({ name }) => name === here) }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, navigateToTab, waiting };
  return act(() => root.render(<BottomBar {...(props as unknown as ComponentProps<typeof BottomBar>)} />));
};
const buttons = () => root.container.queryAll((node) => node.type === 'Pressable').map(({ props }) => props);
const labels = () => buttons().map(({ accessibilityLabel }) => accessibilityLabel);
const selected = () => buttons().map(({ accessibilityState }) => accessibilityState.selected);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot();
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('the bar marks the place that is open', async () => {
  for (const [here, marks] of [['settings', [true, false, false]], ['index', [false, true, false]], ['routines', [false, false, true]], ['memory', [false, false, true]], ['skills', [false, false, true]]] as const) {
    await show(here);
    expect(selected()).toEqual(marks);
  }
  expect(labels()).toEqual(['Settings', 'Chat', 'More, Skills']);
});

test('the Chat button says how many need the user', async () => {
  await show('index', 1);
  expect(labels()[1]).toBe('Chat, 1 needs you');
  await show('index', 3);
  expect(labels()[1]).toBe('Chat, 3 need you');
});

test('the buttons open Settings and Chat, and More offers the other pages', async () => {
  await show('index');
  buttons()[0]!.onPress();
  buttons()[1]!.onPress();
  buttons()[2]!.onPress();
  expect(navigateToTab.mock.calls).toEqual([['settings-key'], ['index-key']]);
  const { options, onPick } = choose.mock.calls[0]![0];
  expect(options).toEqual(['Routines', 'Memory', 'Skills', 'Cancel']);
  for (const index of [0, 1, 2]) onPick(index);
  expect(navigateToTab.mock.calls.slice(2)).toEqual([['routines-key'], ['memory-key'], ['skills-key']]);
});
