import { fetch } from 'expo/fetch';
import * as BackgroundTask from 'expo-background-task';
import { getRandomBytes, randomUUID } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { DaemonClient } from '../api/client';
import { withOldNames } from '../state/renamed';
import { createAlerts, type Phone } from './alerts';
import { notificationsApi } from './api';
import { parseLink, pathOf } from './links';

const TASK = 'orbit.collect-notifications';
/** The shortest that iOS accepts. iOS decides when it really runs, often only when the phone is idle. */
const EVERY_MINUTES = 15;
const TOKEN_WAIT_MS = 10_000;

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const phone: Phone = {
  allow: async () => (await Notifications.requestPermissionsAsync()).granted,
  pushToken: () =>
    Promise.race([
      Notifications.getDevicePushTokenAsync().then(
        ({ data }) => (typeof data === 'string' ? data : null),
        () => null,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), TOKEN_WAIT_MS)),
    ]),
  async show({ title, body, link, sessionId, collapseId }) {
    await Notifications.scheduleNotificationAsync({ identifier: collapseId, content: { title, body, sound: true, data: { link, sessionId } }, trigger: null });
  },
  async watch() {
    if (!(await TaskManager.isTaskRegisteredAsync(TASK))) await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES });
  },
  async unwatch() {
    if (await TaskManager.isTaskRegisteredAsync(TASK)) await BackgroundTask.unregisterTaskAsync(TASK);
    await Notifications.unregisterForNotificationsAsync();
  },
};

export const alerts = createAlerts({
  vault: withOldNames({
    read: (key) => SecureStore.getItemAsync(key, options),
    write: (key, value) => SecureStore.setItemAsync(key, value, options),
    remove: (key) => SecureStore.deleteItemAsync(key, options),
  }),
  phone,
  api: ({ url, token, account }) => notificationsApi(new DaemonClient({ url, token, account, fetch: (url, init) => fetch(url, init), randomBytes: getRandomBytes })),
  newId: randomUUID,
});

/* iOS can start the app in the background only to run this, so it must be defined when the module loads. */
TaskManager.defineTask(TASK, async () => {
  try {
    await alerts.collect();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

let openPath = '/';
export const setOpenPath = (path: string) => {
  openPath = path;
};

const Shown = { shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false };
const Hidden = { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false };

Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    const { sessionId } = request.content.data ?? {};
    const isOnScreen = typeof sessionId === 'string' && openPath === pathOf({ kind: 'chat', id: sessionId });
    return isOnScreen ? Hidden : Shown;
  },
});

export const linkOf = (response: Notifications.NotificationResponse) => parseLink(response.notification.request.content.data?.link);
