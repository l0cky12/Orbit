import { fetch } from 'expo/fetch';
import { getRandomBytes } from 'expo-crypto';
import { addNetworkStateListener } from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { DaemonClient } from '../api/client';
import { Selection } from '../api/schema';
import { createChats } from './chat';
import { createConnection, type Vault } from './connection';
import { createStore } from './store';

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const vault: Vault = {
  read: (key) => SecureStore.getItemAsync(key, options),
  write: (key, value) => SecureStore.setItemAsync(key, value, options),
  remove: (key) => SecureStore.deleteItemAsync(key, options),
};

export const connection = createConnection({ vault, fetch: (url, init) => fetch(url, init), randomBytes: getRandomBytes });
export const chats = createChats(connection.unsent);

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

/** Only the connection itself, so that screens do not render again on every check of whether the computer answers. */
const currentOf = () => connection.store.get().current;
const useCurrent = () => useSyncExternalStore(connection.store.subscribe, currentOf, currentOf);

export function useConnection() {
  useEffect(() => {
    void Promise.all([connection.restore(), restoreChoice()]);
    const front = AppState.addEventListener('change', (next) => {
      if (next === 'active') connection.resume();
      if (next === 'background') connection.pause();
    });
    const network = addNetworkStateListener(({ isConnected }) => isConnected !== false && connection.reconnect());
    return () => {
      front.remove();
      network.remove();
    };
  }, []);
  return useCurrent();
}

export function useClient(): DaemonClient {
  const current = useCurrent();
  if (current.status !== 'connected') throw new Error('this screen needs a connection');
  return current.client;
}
