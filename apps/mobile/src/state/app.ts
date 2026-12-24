import { fetch } from 'expo/fetch';
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import type { DaemonClient } from '../api/client';
import { Selection } from '../api/schema';
import { createConnection, type Vault } from './connection';
import { createStore } from './store';
import { useStore } from './use-store';

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const vault: Vault = {
  read: (key) => SecureStore.getItemAsync(key, options),
  write: (key, value) => SecureStore.setItemAsync(key, value, options),
  remove: (key) => SecureStore.deleteItemAsync(key, options),
};

export const connection = createConnection({ vault, fetch: (url, init) => fetch(url, init), randomBytes: getRandomBytes });

/** The model that new chats start with. */
const CHOICE = 'orbit.choice';
export const lastChoice = createStore<{ selection: Selection | null }>({ selection: null });

export function rememberChoice(selection: Selection | null) {
  lastChoice.set({ selection });
  void (selection ? vault.write(CHOICE, JSON.stringify(selection)) : vault.remove(CHOICE)).catch(() => {});
}

async function restoreChoice() {
  try {
    lastChoice.set({ selection: Selection.nullable().parse(JSON.parse((await vault.read(CHOICE)) ?? 'null')) });
  } catch {
    rememberChoice(null);
  }
}

export function useConnection() {
  useEffect(() => void Promise.all([connection.restore(), restoreChoice()]), []);
  return useStore(connection.store).current;
}

export function useClient(): DaemonClient {
  const { current } = useStore(connection.store);
  if (current.status !== 'connected') throw new Error('this screen needs a connection');
  return current.client;
}
