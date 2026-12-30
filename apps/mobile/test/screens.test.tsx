import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Chats from '../src/app/(tabs)/index';
import { ConnectForm } from '../src/connect/ConnectForm';
import { Icon } from '../src/ui/Icon';
import { Screen } from '../src/ui/Screen';

const sessions = vi.fn();
let focused = false;

// The protected route changes focus without sending an initial focus event.
vi.mock('expo-router', () => ({ useRouter: vi.fn(), useIsFocused: () => focused, useFocusEffect: vi.fn() }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-symbols', () => ({ SymbolView: 'SymbolView' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'Provider', SafeAreaView: 'SafeAreaView' }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  StyleSheet: { create: (styles: object) => styles },
  Platform: { select: ({ ios }: { ios: string }) => ios },
  useColorScheme: () => 'light',
  View: 'View', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', RefreshControl: 'RefreshControl',
}));
vi.mock('../src/state/app', () => ({
  useClient: () => ({ sessions, agents: noAgents }),
  connection: { drafts: {}, unsent: {} },
}));
vi.mock('../src/state/use-store', () => ({ useStore: () => ({ reach: { status: 'online' }, byChat: {} }) }));
vi.mock('../src/rooms/RoomsCard', () => ({ RoomsCard: 'RoomsCard' }));
vi.mock('../src/ui/OfflineBanner', () => ({ OfflineBanner: 'OfflineBanner' }));
vi.mock('../src/ui/Button', () => ({ Button: 'Button', IconButton: 'IconButton' }));
vi.mock('../src/ui/Glass', () => ({ Card: 'Card' }));
vi.mock('../src/ui/haptics', () => ({ haptics: {} }));
vi.mock('../src/ui/Row', () => ({ Chip: 'Chip', Row: 'Row' }));
vi.mock('../src/ui/Sky', () => ({ Sky: 'Sky' }));

const noAgents = async () => [];
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot();
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
  sessions.mockReset();
});

test('decorative symbols stay out of the spoken row label', async () => {
  for (const name of ['bubble.left', 'chevron.right', 'clock'] as const) {
    for (const size of [16, 24]) {
      await act(() => root.render(<Icon name={name} size={size} color="black" />));
      expect(root.container.queryAll(node => node.type === 'SymbolView').map(node => node.props.accessibilityElementsHidden)).toEqual([true]);
    }
  }
});

test('keyboard insets apply to the scroller below the top safe area', async () => {
  for (const isRefreshing of [undefined, false, true]) {
    const resource = isRefreshing === undefined ? undefined : { isRefreshing, refresh: async () => {} };
    await act(() => root.render(<Screen title="Chats" resource={resource}>body</Screen>));
    const [scroll] = root.container.queryAll(node => node.type === 'ScrollView');
    expect(scroll!.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(scroll!.parent?.type).toBe('SafeAreaView');
    expect(scroll!.parent?.props.edges).toContain('top');
    expect(scroll!.queryAll(node => node.props.accessibilityRole === 'header')).toHaveLength(1);
  }
});

test('the connection token uses an ordinary field and only shows its value during editing', async () => {
  await act(() => root.render(<ConnectForm submit="Connect" />));
  const token = () => root.container.queryAll(node => node.type === 'TextInput' && node.props.testID === 'token')[0]!.props;
  expect(token().secureTextEntry).toBeFalsy();
  expect(token().textContentType).toBe('none');
  for (const value of ['a', 'sample-123', 'x'.repeat(64), '']) {
    await act(() => token().onFocus());
    await act(() => token().onChangeText(value));
    expect(token().value).toBe(value);
    await act(() => token().onBlur());
    expect(token().value).toBe('•'.repeat(value.length));
    await act(() => token().onFocus());
    await act(() => token().onChangeText('•x'));
    expect(token().value).toBe(value);
  }
});

test.each([[false, true, true, false, true], [true, false, false, true, true]])('Chats loads once per focus transition starting at %s', async (...states) => {
  sessions.mockResolvedValue([]);
  let loads = 0;
  let previous = false;
  for (const next of states) {
    focused = next;
    if (focused && !previous) loads++;
    await act(() => root.render(<Chats />));
    expect(sessions).toHaveBeenCalledTimes(loads);
    previous = focused;
  }
});

test('Chats orders sessions newest first without ES2023 array methods or mutating the response', async () => {
  class HermesArray<T> extends Array<T> {}
  Object.defineProperty(HermesArray.prototype, 'toSorted', { value: undefined });
  for (const order of [[1, 2, 3], [3, 2, 1], [2, 3, 1]]) {
    const data = HermesArray.from(order, lastSeq => ({ lastSeq, id: String(lastSeq), title: String(lastSeq), origin: { kind: 'chat' } }));
    sessions.mockResolvedValue(Object.freeze(data));
    focused = true;
    await act(() => root.render(<Chats key={order.join()} />));
    expect(root.container.queryAll(node => node.type === 'Row').map(node => node.props.title)).toEqual(['3', '2', '1']);
  }
});
