import { clearLastNotificationResponse, useLastNotificationResponse } from 'expo-notifications';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Alert, AppState, Linking } from 'react-native';
import { problemText, type DaemonClient } from '../api/client';
import { inbox, saveBots } from '../intents/files';
import { emptyInbox, InboxProblem } from '../intents/inbox';
import { chatsFor, connection } from '../state/app';
import { useStore } from '../state/use-store';
import { notificationsApi } from './api';
import { pathOf } from './links';
import { alerts, linkOf, setOpenPath } from './phone';
import { findChat } from './target';

const POLL_MS = 15_000;
/** iOS can start the app for the background task while the phone is locked. The saved connection cannot be read then, and looks as if there were none. */
let mayBeLocked = AppState.currentState !== 'active';
let isEmptying = false;

function isCurrent(client: DaemonClient) {
  const { current } = connection.store.get();
  return current.status === 'connected' && current.client === client;
}

export function DeviceHooks() {
  const { current } = useStore(connection.store);
  useEffect(() => {
    if (!mayBeLocked) return;
    const onFront = () => {
      if (!mayBeLocked || AppState.currentState !== 'active') return;
      mayBeLocked = false;
      if (connection.store.get().current.status === 'none') void connection.restore();
    };
    const front = AppState.addEventListener('change', onFront);
    onFront();
    return () => front.remove();
  }, []);

  return current.status === 'connected' ? <Connected client={current.client} token={current.token} /> : null;
}

function Connected({ client, token }: { client: DaemonClient; token: string }) {
  const router = useRouter();
  const path = usePathname();
  const response = useLastNotificationResponse();
  const deferred = useRef(new Set<string>());
  const retry = useRef({ after: 0, delay: POLL_MS });
  const announced = useRef<string | null>(null);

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

  const takeRequests = useEffectEvent(async (isNew: boolean) => {
    if (isEmptying || !isCurrent(client) || (!isNew && Date.now() < retry.current.after)) return;
    isEmptying = true;
    try {
      const api = notificationsApi(client);
      const { unsent, selection } = connection;
      const isUnsent = (chat: string) => chat in unsent.store.get().byChat;
      if (isNew) deferred.current.clear();
      const { sent, waiting } = await emptyInbox({ deferred: deferred.current, inbox, client, findBot: (id) => findChat(api, 'bot', id), chats: chatsFor(client), isUnsent, selection });
      if (!isCurrent(client)) return;
      retry.current = { after: 0, delay: POLL_MS };
      if (sent !== null) {
        const target = pathOf({ kind: 'chat', id: sent });
        /* A chat that is already on the screen does not show a message that another copy of it could not send. */
        if (isUnsent(sent)) router.push(target as Href);
        else open(target);
      }
      if (waiting !== null && waiting !== announced.current) Alert.alert('Skydocked sends it later', 'This chat is still busy with an earlier message, or could not send it. Keep Skydocked open, and your new message follows.');
      announced.current = waiting;
    } catch (error) {
      if (!isCurrent(client)) return;
      if (error instanceof InboxProblem) {
        const { file } = error;
        if (!file) return Alert.alert('Could not send it to Skydocked', error.message);
        deferred.current.add(file);
        Alert.alert('Could not send the image', error.message, [
          { text: 'Keep for later', style: 'cancel' },
          { text: 'Discard request', style: 'destructive', onPress: () => {
            if (!isCurrent(client)) return;
            inbox.remove(file);
            deferred.current.delete(file);
          } },
        ]);
      } else {
        const delay = Math.min(300_000, retry.current.delay * 2);
        retry.current = { after: Date.now() + delay, delay };
        if (isNew) Alert.alert('Could not send it to Skydocked', `${problemText(error)} Skydocked tries again while the app is open.`);
      }
    } finally {
      isEmptying = false;
    }
  });

  useEffect(() => {
    const onFront = () => {
      void takeRequests(true);
      void alerts.collect().catch(() => {});
      void notificationsApi(client).bots().then((bots) => isCurrent(client) && saveBots(bots)).catch(() => {});
    };
    onFront();
    void alerts.refresh({ url: client.url, token, account: client.account }).catch(() => {});
    const front = AppState.addEventListener('change', (next) => next === 'active' && onFront());
    const asked = Linking.addEventListener('url', () => void takeRequests(true));
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      void takeRequests(false);
      void alerts.collect().catch(() => {});
    }, POLL_MS);
    return () => {
      front.remove();
      asked.remove();
      clearInterval(timer);
    };
  }, [client, token]);
  return null;
}
