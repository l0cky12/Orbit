import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import { z } from 'zod';
import { problemText } from '../api/client';
import { useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { haptics } from '../ui/haptics';
import { Permissions } from './permissions';

const Capabilities = z.object({ editPermissions: z.boolean().catch(false) });

export function usePermissions() {
  const client = useClient();
  const load = useCallback(async () => {
    const [settings, canEdit] = await Promise.all([
      client.request('/v1/permissions', Permissions),
      client.account ? client.request('/v1/home/capabilities', Capabilities).then(({ editPermissions }) => editPermissions) : true,
    ]);
    return { settings, canEdit };
  }, [client]);
  const resource = useResource(load);
  const [isBusy, setBusy] = useState(false);
  const { replace } = resource;

  /** Starts from the newest settings, so a change that the desktop app made in the meantime stays. */
  const change = async (patchOf: (current: Permissions) => Partial<Permissions>): Promise<boolean> => {
    setBusy(true);
    try {
      const current = await client.request('/v1/permissions', Permissions);
      const settings = await client.request('/v1/permissions', Permissions, { method: 'PUT', body: { ...current, ...patchOf(current) } });
      replace({ settings, canEdit: true });
      haptics.good();
      return true;
    } catch (error) {
      haptics.bad();
      Alert.alert('Could not save it', problemText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { resource, isBusy, change };
}
