import { useMemo } from 'react';
import { useClient } from '../state/app';
import { vaultCalls } from './api';

export function useVault() {
  const client = useClient();
  return useMemo(() => vaultCalls(client), [client]);
}
