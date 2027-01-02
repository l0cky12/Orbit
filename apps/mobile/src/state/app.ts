import { fetch } from 'expo/fetch';
import { getRandomBytes } from 'expo-crypto';
import { addNetworkStateListener } from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { DaemonClient } from '../api/client';
import { forgetIntents } from '../intents/files';
import { alerts } from '../notifications/phone';
import { createChats } from './chat';
import { createConnection } from './connection';
import { forgetSeen } from './keep';
import { withOldNames } from './renamed';

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const vault = withOldNames({
  read: (key) => SecureStore.getItemAsync(key, options),
  write: (key, value) => SecureStore.setItemAsync(key, value, options),
  remove: (key) => SecureStore.deleteItemAsync(key, options),
});

export const connection = createConnection({
  vault,
  fetch: (url, init) => fetch(url, init),
  randomBytes: getRandomBytes,
  async resetDevice() {
    await alerts.disconnect();
    forgetIntents();
    forgetSeen();
  },
});

const chatCache = new WeakMap<DaemonClient, ReturnType<typeof createChats>>();

export function chatsFor(client: DaemonClient) {
  const cached = chatCache.get(client);
  if (cached) return cached;
  const chats = createChats(connection.unsent, connection.drafts);
  chatCache.set(client, chats);
  return chats;
}

/** Only the connection itself, so that screens do not render again on every check of whether the computer answers. */
const currentOf = () => connection.store.get().current;
const useCurrent = () => useSyncExternalStore(connection.store.subscribe, currentOf, currentOf);

export function useConnection() {
  useEffect(() => {
    void connection.restore();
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
