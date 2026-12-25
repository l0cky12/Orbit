import { clearLastNotificationResponse, useLastNotificationResponse } from 'expo-notifications';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useEffectEvent } from 'react';
import { Alert, AppState, Linking } from 'react-native';
import { problemText, type DaemonClient } from '../api/client';
import { forgetIntents, inbox, saveBots } from '../intents/files';
import { emptyInbox, InboxProblem } from '../intents/inbox';
import { chats, connection, lastChoice } from '../state/app';
import { useStore } from '../state/use-store';
import { notificationsApi } from './api';
import { pathOf } from './links';
import { alerts, linkOf, setOpenPath } from './phone';

const COLLECT_MS = 15_000;
let isEmptying = false;

/** Connects the app to what comes from outside it: notifications, and requests from Siri, Shortcuts and the share sheet. */
export function DeviceHooks() {
  const { current } = useStore(connection.store);
  if (current.status === 'none') return <Disconnected />;
  return current.status === 'connected' ? <Connected client={current.client} token={current.token} /> : null;
}

function Disconnected() {
  useEffect(() => {
    void alerts.turnOff().catch(() => {});
    forgetIntents();
  }, []);
  return null;
}

function Connected({ client, token }: { client: DaemonClient; token: string }) {
  const router = useRouter();
  const path = usePathname();
  const response = useLastNotificationResponse();
  const { url } = client;

  useEffect(() => setOpenPath(path), [path]);

  const open = useEffectEvent((target: string) => {
    if (target !== path) router.push(target as Href);
  });
  useEffect(() => {
    if (!response) return;
    const link = linkOf(response);
    clearLastNotificationResponse();
    if (link) open(pathOf(link));
  }, [response]);

  const takeRequests = useCallback(async () => {
    if (isEmptying) return;
    isEmptying = true;
    try {
      const { bots } = notificationsApi(client);
      const opened = await emptyInbox({ inbox, client, bots, chats, selection: lastChoice.get().selection });
      if (opened) open(`${pathOf({ kind: 'chat', id: opened.id })}${opened.draft ? `?draft=${encodeURIComponent(opened.draft)}` : ''}`);
    } catch (error) {
      Alert.alert('Could not send it to Orbit', error instanceof InboxProblem ? error.message : `${problemText(error)} Orbit tries again when you open the app.`);
    } finally {
      isEmptying = false;
    }
  }, [client]);

  useEffect(() => {
    const onFront = () => {
      void takeRequests();
      void alerts.collect().catch(() => {});
      void notificationsApi(client).bots().then(saveBots).catch(() => {});
    };
    onFront();
    void alerts.refresh({ url, token }).catch(() => {});
    const front = AppState.addEventListener('change', (next) => next === 'active' && onFront());
    const asked = Linking.addEventListener('url', () => void takeRequests());
    const timer = setInterval(() => AppState.currentState === 'active' && void alerts.collect().catch(() => {}), COLLECT_MS);
    return () => {
      front.remove();
      asked.remove();
      clearInterval(timer);
    };
  }, [client, url, token, takeRequests]);
  return null;
}
