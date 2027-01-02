import * as SecureStore from 'expo-secure-store';
import { Appearance } from 'react-native';
import { z } from 'zod';
import { createStore } from './store';

const LOOK = 'skydocked.look';
const SEEN = 'skydocked.seen';
/** A Home holds at most 200 Bots, so a chat that is still in the list never falls out. */
const MOST_SEEN = 250;

const Scheme = z.enum(['auto', 'light', 'dark']).catch('auto');
export type Scheme = z.infer<typeof Scheme>;
const Seen = z.record(z.string(), z.number()).catch({});

const read = (key: string): string | null => {
  try {
    return SecureStore.getItem(key);
  } catch {
    return null;
  }
};
const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? '{}');
  } catch {
    return {};
  }
};
const write = (key: string, value: string) => void SecureStore.setItemAsync(key, value).catch(() => {});

/** What this phone remembers for itself: the theme, and how far each chat was read. */
export const look = createStore<{ scheme: Scheme }>({ scheme: Scheme.parse(read(LOOK)) });
export const seen = createStore<{ byChat: Readonly<Record<string, number>> }>({ byChat: Seen.parse(parsed(read(SEEN))) });

if (look.get().scheme !== 'auto') Appearance.setColorScheme(look.get().scheme);

export function pickScheme(scheme: Scheme) {
  look.set({ scheme });
  Appearance.setColorScheme(scheme);
  write(LOOK, scheme);
}

export function markSeen(marks: Readonly<Record<string, number>>) {
  const before = seen.get().byChat;
  if (Object.entries(marks).every(([id, seq]) => before[id] === seq)) return;
  const rest = Object.entries(before).filter(([id]) => !(id in marks));
  const byChat = Object.fromEntries([...rest, ...Object.entries(marks)].slice(-MOST_SEEN));
  seen.set({ byChat });
  write(SEEN, JSON.stringify(byChat));
}

export function forgetSeen() {
  seen.set({ byChat: {} });
  void SecureStore.deleteItemAsync(SEEN).catch(() => {});
}
