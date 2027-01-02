import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const sheet = vi.fn();
vi.mock('react-native', () => ({ ActionSheetIOS: { showActionSheetWithOptions: sheet } }));

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllEnvs();
  sheet.mockReset();
});

const options = ['Copy', 'Reply', 'Cancel'];

test('an iPhone opens its own action sheet, and Cancel picks nothing', async () => {
  vi.stubEnv('EXPO_OS', 'ios');
  const { choose, openChoice } = await import('../src/ui/choose');
  const onPick = vi.fn();
  choose({ options, onPick });
  const [shown, picked] = sheet.mock.calls[0]!;
  expect(shown).toEqual({ options, cancelButtonIndex: 2 });
  picked(2);
  expect(onPick).not.toHaveBeenCalled();
  picked(1);
  expect(onPick).toHaveBeenCalledWith(1);
  expect(openChoice.get().choice).toBeNull();
});

test('Android has no action sheet, so the app draws the choice itself', async () => {
  vi.stubEnv('EXPO_OS', 'android');
  const { choose, openChoice } = await import('../src/ui/choose');
  choose({ options, onPick: vi.fn() });
  expect(sheet).not.toHaveBeenCalled();
  expect(openChoice.get().choice?.options).toEqual(options);
});

test('each build names its own device', async () => {
  vi.stubEnv('EXPO_OS', 'android');
  expect((await import('../src/chat/draft-status')).unsentStatus('saved')).toMatch(/Kept on this phone/);
  vi.resetModules();
  vi.stubEnv('EXPO_OS', 'ios');
  expect((await import('../src/chat/draft-status')).unsentStatus('saved')).toMatch(/Kept on this iPhone/);
});
