import { z } from 'zod';
import { DaemonError } from '../api/client';
import { Account } from '../api/home';
import type { Vault } from '../state/connection';
import type { Device, Message, NotificationSettings, NotificationsApi } from './api';

const SAVED_AS = 'skydocked.notifications';
/** The background task runs without the app's own connection, which the phone cannot read while it is locked. So this entry has a copy. */
const Saved = z.object({ deviceId: z.string(), url: z.string(), token: z.string(), account: Account.optional(), shown: z.array(z.string()) });
type Saved = z.infer<typeof Saved>;
export type RegisteredDevice = Device & { backgroundUnavailable: boolean };
export type Computer = Pick<Saved, 'url' | 'token' | 'account'>;

export type Phone = {
  allow(): Promise<boolean>;
  /** Null when this build cannot receive pushes from Apple, as with a free Apple Account. */
  pushToken(): Promise<string | null>;
  show(message: Message): Promise<void>;
  watch(): Promise<void>;
  /** Also gives up the push token, so that Apple refuses what a computer still sends. */
  unwatch(): Promise<void>;
};

const DEFAULTS: NotificationSettings = { webhook: null, mutedBots: [], quietHours: null, showPreview: false };

const isMissing = (error: unknown) => error instanceof DaemonError && error.status === 404;

export function createAlerts({ vault, phone, api, newId }: { vault: Vault; phone: Phone; api: (computer: Computer) => NotificationsApi; newId: () => string }) {
  let last: Promise<unknown> = Promise.resolve();
  /** One change at a time, so that the timer in front and the background task do not show the same message twice. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  };

  async function read(): Promise<Saved | null> {
    const text = await vault.read(SAVED_AS);
    try {
      return Saved.parse(JSON.parse(text ?? 'null'));
    } catch {
      return null;
    }
  }
  const save = (saved: Saved) => vault.write(SAVED_AS, JSON.stringify(saved));

  function sameAccount(saved: Saved, computer: Computer) {
    if (!saved.account && !computer.account) return true;
    return saved.url === computer.url && saved.account?.id === computer.account?.id;
  }

  const removeFrom = ({ deviceId, ...computer }: Saved) =>
    api(computer)
      .remove(deviceId)
      .catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });

  async function register(saved: Saved, change: Partial<NotificationSettings> = {}): Promise<RegisteredDevice> {
    const known = (await api(saved).devices()).find(({ id }) => id === saved.deviceId);
    const { webhook, mutedBots, quietHours, showPreview } = known ?? DEFAULTS;
    const device = await api(saved).register(saved.deviceId, { webhook, mutedBots, quietHours, showPreview, ...change, apnsToken: await phone.pushToken() });
    const before = await read();
    if (!known && before && before.url !== saved.url) await removeFrom(before).catch(() => {});
    await save(saved);
    // A registration can survive a failed scheduling attempt, including across app launches.
    const backgroundUnavailable = await phone.watch().then(() => false, () => true);
    return { ...device, backgroundUnavailable };
  }

  async function forget() {
    await vault.remove(SAVED_AS);
    await phone.unwatch();
  }

  return {
    /** Null when the user did not allow notifications. */
    turnOn: (computer: Computer) =>
      inTurn(async () => {
        if (!(await phone.allow())) return null;
        const saved = await read();
        const previous = saved && sameAccount(saved, computer) ? saved : { deviceId: newId(), shown: [] };
        return register({ ...previous, ...computer });
      }),
    /** Registers again at each start, because Apple can replace the push token and the computer can lose its list. */
    refresh: (computer: Computer) =>
      inTurn(async () => {
        const saved = await read();
        if (saved && !sameAccount(saved, computer)) {
          await forget();
          return null;
        }
        return saved && register({ ...saved, ...computer });
      }),
    change: (change: Partial<NotificationSettings>) =>
      inTurn(async () => {
        const saved = await read();
        return saved && register(saved, change);
      }),
    test: () =>
      inTurn(async () => {
        const saved = await read();
        return saved && api(saved).test(saved.deviceId);
      }),
    /** Fails when the computer does not answer, because it would go on sending. */
    turnOff: () =>
      inTurn(async () => {
        const saved = await read();
        if (saved) await removeFrom(saved);
        await forget();
      }),
    /** For when the user disconnects. The token has to go now, whether or not the computer answers. */
    disconnect: () =>
      inTurn(async () => {
        const saved = await read();
        if (!saved) return;
        await vault.remove(SAVED_AS);
        await phone.unwatch().catch(() => {});
        await removeFrom(saved).catch(() => {});
      }),
    /** Shows the messages that no push channel took. */
    collect: () =>
      inTurn(async () => {
        const saved = await read();
        if (!saved) return 0;
        const waiting = await api(saved)
          .collect(saved.deviceId, saved.shown)
          .catch((error: unknown) => {
            if (isMissing(error)) return [];
            throw error;
          });
        /* The computer has dropped the ones from last time by now. */
        const shown: string[] = [];
        for (const { entry, message } of waiting) {
          await phone.show(message);
          shown.push(entry);
          await save({ ...saved, shown });
        }
        return waiting.length;
      }),
  };
}
