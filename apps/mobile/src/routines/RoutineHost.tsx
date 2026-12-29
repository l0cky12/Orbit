import { useCallback, useEffect, useRef } from 'react';
import { providerName } from '../lib/models';
import { connection, useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { useStore } from '../state/use-store';
import { Label } from '../ui/Label';

export function RoutineHost() {
  const client = useClient();
  const { reach } = useStore(connection.store);
  const offline = reach.status === 'offline';
  const load = useCallback(async () => {
    const { configured } = await client.overview();
    return { configured, checkedAt: Date.now() };
  }, [client]);
  const { data, error, reload } = useResource(load);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!offline && wasOffline.current) void reload();
    wasOffline.current = offline;
  }, [offline, reload]);

  const provider = data?.configured;
  return (
    <>
      <Label variant="strong">{client.account ? `Skydocked Home · ${client.account.email}` : 'Paired host'} · {client.url}</Label>
      <Label variant="small" color={offline || error ? 'warn' : 'textSoft'}>
        {offline ? 'Offline · Details may be stale' : error ? 'Host check failed · Details may be stale' : data ? 'Connected' : 'Checking host…'}
        {data && ` · Last host check ${new Date(data.checkedAt).toLocaleString()}`}
        {' · Default provider: '}{provider ? [providerName(provider.provider), provider.model].filter(Boolean).join(' / ') : 'Unknown'}
      </Label>
      <Label variant="small" color="textSoft">
        {client.account
          ? 'Your private box can run while your computer sleeps or is off. Hosting charges may apply.'
          : 'Sleep or shutdown stops checks on the paired host. Keep it awake with Skydocked running.'}
        {' '}Your provider may charge for each run, including Run now.
      </Label>
    </>
  );
}
