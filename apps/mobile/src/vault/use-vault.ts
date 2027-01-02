import { randomUUID } from 'expo-crypto';
import { useMemo } from 'react';
import type { DaemonClient } from '../api/client';
import { useClient } from '../state/app';
import { vaultCalls, type VaultCalls } from './api';
import { createHomeVault, type HomeVault } from './home';

/** One for each sign-in, so that every Vault screen uses the same open session. */
const homes = new WeakMap<DaemonClient, HomeVault>();

/** Null for a Skydocked on a computer, which opens its Vault with the keyring of the computer. */
export function useHomeVault(): HomeVault | null {
  const client = useClient();
  if (!client.account) return null;
  const home = homes.get(client) ?? createHomeVault(client, randomUUID());
  homes.set(client, home);
  return home;
}

export function useVault(): VaultCalls {
  const client = useClient();
  const home = useHomeVault();
  return useMemo(() => home?.calls ?? vaultCalls(client), [client, home]);
}
