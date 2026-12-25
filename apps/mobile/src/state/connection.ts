import { z } from 'zod';
import { parseAddress } from '../api/address';
import { DaemonClient, DaemonError, problemText, type Fetch, type Network } from '../api/client';
import type { Outgoing } from './chat';
import { createStore, type Store } from './store';

const SAVED_AS = 'orbit.connection';
const UNSENT_AS = 'orbit.unsent';
const Saved = z.object({ url: z.string(), token: z.string() });
const SavedUnsent = z.record(z.string(), z.object({ turnId: z.string(), text: z.string(), problem: z.string().nullable() }));
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** The relay answers with this status when Orbit on the computer does not. */
const ORBIT_STOPPED = 502;

export const NEW_CHAT = 'new';

export type Vault = { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
export type Checked = { ok: true; url: string; token: string; tookMs: number; version: string | undefined } | { ok: false; problem: string };
export type ConnectionState = { status: 'loading' } | { status: 'none' } | { status: 'connected'; client: DaemonClient; token: string };
export type Offline = { status: 'offline'; cause: 'unreachable' | 'stopped'; isChecking: boolean };
export type Reach = { status: 'online' } | Offline;
export type Unsent = {
  store: Store<{ byChat: Readonly<Record<string, Outgoing>> }>;
  keep(chat: string, outgoing: Outgoing | null): void;
  restore(): Promise<void>;
  clear(): Promise<void>;
};
export type Connection = {
  store: Store<{ current: ConnectionState; reach: Reach }>;
  /** Messages that did not reach the computer yet, by conversation, kept on the phone until they do or you delete them. */
  unsent: Unsent;
  restore(): Promise<void>;
  check(address: string, token: string): Promise<Checked>;
  connect(checked: Extract<Checked, { ok: true }>): Promise<void>;
  forget(): Promise<void>;
  /** Checks at once whether the computer answers again. */
  reconnect(): void;
  /** iOS cuts connections in the background, so checks stop there and run at once when the app is in front again. */
  pause(): void;
  resume(): void;
};

const TOKEN = /^[\x21-\x7e]+$/;
const ONLINE: Reach = { status: 'online' };

/** Doubles from one second up to thirty, then picks a random point in the upper half so that retries do not fall in step. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

function parseSaved<T>(schema: z.ZodType<T>, text: string | null): T | undefined {
  try {
    return schema.safeParse(JSON.parse(text ?? 'null')).data;
  } catch {
    return undefined;
  }
}

export function createUnsent(vault: Vault): Unsent {
  const store = createStore<{ byChat: Readonly<Record<string, Outgoing>> }>({ byChat: {} });
  let saving = Promise.resolve();
  const save = () => {
    saving = saving.then(() => vault.write(UNSENT_AS, JSON.stringify(store.get().byChat))).catch(() => {});
  };
  return {
    store,
    keep(chat, outgoing) {
      const others = Object.fromEntries(Object.entries(store.get().byChat).filter(([key]) => key !== chat));
      store.set({ byChat: outgoing ? { ...others, [chat]: outgoing } : others });
      save();
    },
    async restore() {
      store.set({ byChat: parseSaved(SavedUnsent, await vault.read(UNSENT_AS).catch(() => null)) ?? {} });
    },
    async clear() {
      store.set({ byChat: {} });
      await saving;
      await vault.remove(UNSENT_AS);
    },
  };
}

export function createConnection({ vault, now = Date.now, random = Math.random, ...network }: Network & { vault: Vault; now?: () => number; random?: () => number }): Connection {
  const store = createStore<{ current: ConnectionState; reach: Reach }>({ current: { status: 'loading' }, reach: ONLINE });
  const unsent = createUnsent(vault);
  let era = 0;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isInFront = true;
  let isChecking = false;

  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function found() {
    attempt = 0;
    stopTimer();
    if (store.get().reach.status === 'offline') store.set({ reach: ONLINE });
  }

  function lost(cause: Offline['cause']) {
    const { reach } = store.get();
    if (reach.status === 'online' || reach.cause !== cause) store.set({ reach: { status: 'offline', cause, isChecking } });
    schedule();
  }

  function schedule() {
    if (!isInFront || isChecking || timer !== undefined || store.get().reach.status === 'online') return;
    timer = setTimeout(() => void probe(), retryDelay(attempt, random));
    attempt += 1;
  }

  async function probe(evenIfOnline = false) {
    stopTimer();
    const { current, reach } = store.get();
    if (!isInFront || isChecking || current.status !== 'connected' || (reach.status === 'online' && !evenIfOnline)) return;
    isChecking = true;
    if (reach.status === 'offline') store.set({ reach: { ...reach, isChecking: true } });
    const failure = await current.client.health().then(
      () => null,
      (error: unknown) => error,
    );
    isChecking = false;
    const isUnreachable = failure instanceof DaemonError && failure.problem === 'unreachable';
    if (isUnreachable && store.get().current === current) lost('unreachable');
    const after = store.get().reach;
    if (after.status === 'offline' && after.isChecking) store.set({ reach: { ...after, isChecking: false } });
    schedule();
  }

  /**
   * Every answer from Orbit shows that the computer is there. The relay proves its identity even when Orbit is not
   * running, so that proof alone does not count. A request that was stopped, by its caller or by its time limit, says
   * nothing for sure, so it only starts a check.
   */
  const watched =
    (mine: number): Fetch =>
    async (url, init) => {
      let reply: Awaited<ReturnType<Fetch>>;
      try {
        reply = await network.fetch(url, init);
      } catch (error) {
        if (mine !== era) throw error;
        if (!init.signal.aborted) lost('unreachable');
        else if (store.get().reach.status === 'online') void probe(true);
        throw error;
      }
      if (mine !== era) return reply;
      if (reply.status === ORBIT_STOPPED) lost('stopped');
      else if (new URL(url).pathname !== '/identity') found();
      return reply;
    };

  function become(saved: z.infer<typeof Saved> | undefined) {
    era += 1;
    attempt = 0;
    stopTimer();
    const current: ConnectionState = saved
      ? { status: 'connected', client: new DaemonClient({ ...saved, randomBytes: network.randomBytes, fetch: watched(era) }), token: saved.token }
      : { status: 'none' };
    store.set({ current, reach: ONLINE });
  }

  function reconnect() {
    attempt = 0;
    void probe();
  }

  return {
    store,
    unsent,
    async restore() {
      const [text] = await Promise.all([vault.read(SAVED_AS).catch(() => null), unsent.restore()]);
      become(parseSaved(Saved, text));
    },
    async check(typedAddress, typedToken) {
      const address = parseAddress(typedAddress);
      if (!address.ok) return address;
      const token = typedToken.trim();
      if (!token) return { ok: false, problem: 'Paste the token from the computer.' };
      if (!TOKEN.test(token)) return { ok: false, problem: 'The token is one line without spaces. Copy it again from the computer.' };
      const start = now();
      try {
        const { version } = await new DaemonClient({ url: address.url, token, ...network }).health();
        return { ok: true, url: address.url, token, tookMs: now() - start, version };
      } catch (error) {
        return { ok: false, problem: problemText(error) };
      }
    },
    async connect({ url, token }) {
      const { current } = store.get();
      await vault.write(SAVED_AS, JSON.stringify({ url, token }));
      if (current.status === 'connected' && current.client.url !== url) await unsent.clear();
      become({ url, token });
    },
    async forget() {
      await Promise.all([vault.remove(SAVED_AS), unsent.clear()]);
      become(undefined);
    },
    reconnect,
    pause() {
      isInFront = false;
      stopTimer();
    },
    resume() {
      isInFront = true;
      reconnect();
    },
  };
}
