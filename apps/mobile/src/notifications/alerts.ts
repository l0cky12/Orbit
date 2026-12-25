import { z } from 'zod';
import { DaemonError } from '../api/client';
import type { Vault } from '../state/connection';
import type { Device, Message, NotificationSettings, NotificationsApi } from './api';

const SAVED_AS = 'orbit.notifications';
/** The background task runs without the app's own connection, which the phone cannot read while it is locked. So this entry has a copy. */
const Saved = z.object({ deviceId: z.string(), url: z.string(), token: z.string(), shown: z.number().int() });
type Saved = z.infer<typeof Saved>;
export type Link = { url: string; token: string };

export type Phone = {
  name: string;
  allow(): Promise<boolean>;
  /** Null when this build cannot receive pushes from Apple, as with a free Apple Account. */
  pushToken(): Promise<string | null>;
  show(message: Message): Promise<void>;
  watch(): Promise<void>;
  unwatch(): Promise<void>;
};

const DEFAULTS: NotificationSettings = { webhook: null, mutedBots: [], quietHours: null, showPreview: false };

export type Alerts = ReturnType<typeof createAlerts>;

export function createAlerts({ vault, phone, api, newId }: { vault: Vault; phone: Phone; api: (link: Link) => NotificationsApi; newId: () => string }) {
  let last: Promise<unknown> = Promise.resolve();
  /** One change at a time, so that the timer in front and the background task do not show the same message twice. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  };

  async function read(): Promise<Saved | null> {
    try {
      return Saved.parse(JSON.parse((await vault.read(SAVED_AS)) ?? 'null'));
    } catch {
      return null;
    }
  }
  const save = (saved: Saved) => vault.write(SAVED_AS, JSON.stringify(saved));

  async function register(link: Link, saved: Saved, change: Partial<NotificationSettings>): Promise<Device> {
    const known = (await api(link).devices()).find(({ id }) => id === saved.deviceId);
    const { webhook, mutedBots, quietHours, showPreview } = known ?? DEFAULTS;
    const device = await api(link).register(saved.deviceId, { webhook, mutedBots, quietHours, showPreview, ...change, name: phone.name, apnsToken: await phone.pushToken() });
    /* A computer that does not know this phone counts its messages from 1 again. */
    await save({ ...saved, ...link, shown: known ? saved.shown : 0 });
    return device;
  }

  return {
    /** Null when the user did not allow notifications. */
    turnOn: (link: Link) =>
      inTurn(async () => {
        if (!(await phone.allow())) return null;
        const device = await register(link, { ...((await read()) ?? { deviceId: newId(), shown: 0 }), ...link }, {});
        await phone.watch();
        return device;
      }),
    /** Registers again at each start, because Apple can replace the push token and the computer can lose its list. */
    refresh: (link: Link) =>
      inTurn(async () => {
        const saved = await read();
        if (!saved) return null;
        return register(link, saved, {});
      }),
    change: (link: Link, change: Partial<NotificationSettings>) =>
      inTurn(async () => {
        const saved = await read();
        return saved && register(link, saved, change);
      }),
    test: (link: Link) =>
      inTurn(async () => {
        const saved = await read();
        return saved && api(link).test(saved.deviceId);
      }),
    turnOff: () =>
      inTurn(async () => {
        const saved = await read();
        if (!saved) return;
        await vault.remove(SAVED_AS);
        await phone.unwatch();
        await api(saved).remove(saved.deviceId).catch(() => {});
      }),
    /** Shows the messages that no push channel took. */
    collect: () =>
      inTurn(async () => {
        const saved = await read();
        if (!saved) return 0;
        const waiting = await api(saved)
          .collect(saved.deviceId, saved.shown)
          .catch((error: unknown) => {
            if (error instanceof DaemonError && error.status === 404) return [];
            throw error;
          });
        for (const { message } of waiting) await phone.show(message);
        const newest = waiting.at(-1);
        if (newest) await save({ ...saved, shown: newest.number });
        return waiting.length;
      }),
  };
}
