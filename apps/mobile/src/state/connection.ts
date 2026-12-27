import { z } from 'zod';
import { parseAddress } from '../api/address';
import { DaemonClient, DaemonError, problemText, type Fetch, type Network } from '../api/client';
import { Account, accountScope, canRestoreSession, login, revoke } from '../api/home';
import { Selection } from '../api/schema';
import type { Outgoing } from './chat';
import { createStore, type Store } from './store';

const SAVED_AS = 'orbit.connection';
const UNSENT_AS = 'orbit.unsent';
const CHOICE = 'orbit.choice';
const Saved = z.object({ url: z.string(), token: z.string(), account: Account.optional() });
type Saved = z.infer<typeof Saved>;
const SavedUnsent = z.record(z.string(), z.object({ turnId: z.string(), text: z.string(), problem: z.string().nullable() }));
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** The relay answers with this status when Orbit on the computer does not. */
const ORBIT_STOPPED = 502;

export const NEW_CHAT = 'new';

export type Vault = { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
export type Checked = { ok: true; url: string; token: string; tookMs: number; version: string | undefined } | { ok: false; problem: string };
export type ConnectionState = { status: 'loading' } | { status: 'none' } | { status: 'connected'; client: DaemonClient; token: string };
export type Offline = { status: 'offline'; cause: 'unreachable' | 'stopped' | 'home'; isChecking: boolean };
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
  readonly unsent: Unsent;
  restore(): Promise<void>;
  check(address: string, token: string): Promise<Checked>;
  connect(checked: Extract<Checked, { ok: true }>): Promise<void>;
  signIn(server: string, email: string, password: string): Promise<void>;
  forget(): Promise<boolean>;
  readonly selection: Selection | null;
  rememberChoice(selection: Selection | null): void;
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

export function createUnsent(vault: Vault, scope = ''): Unsent {
  const key = UNSENT_AS + scope;
  let closed = false;
  const store = createStore<{ byChat: Readonly<Record<string, Outgoing>> }>({ byChat: {} });
  let saving = Promise.resolve();
  const save = () => {
    saving = saving.then(() => vault.write(key, JSON.stringify(store.get().byChat))).catch(() => {});
  };
  return {
    store,
    keep(chat, outgoing) {
      if (closed) return;
      const others = Object.fromEntries(Object.entries(store.get().byChat).filter(([key]) => key !== chat));
      store.set({ byChat: outgoing ? { ...others, [chat]: outgoing } : others });
      save();
    },
    async restore() {
      store.set({ byChat: parseSaved(SavedUnsent, await vault.read(key).catch(() => null)) ?? {} });
    },
    async clear() {
      closed = true;
      store.set({ byChat: {} });
      await saving;
      await vault.remove(key);
    },
  };
}

type Options = Network & { vault: Vault; resetDevice?: () => Promise<void>; now?: () => number; random?: () => number };

export function createConnection({ vault, resetDevice, now = Date.now, random = Math.random, ...network }: Options): Connection {
  const store = createStore<{ current: ConnectionState; reach: Reach }>({ current: { status: 'loading' }, reach: ONLINE });
  let unsent = createUnsent(vault);
  let choiceKey = CHOICE;
  let selection: Selection | null = null;
  let savingChoice = Promise.resolve();
  let changing = false;
  let era = 0;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isInFront = true;
  let isChecking = false;

  async function change<T>(work: () => Promise<T>): Promise<T> {
    if (changing) throw new DaemonError('rejected', 'A connection change is already in progress.');
    changing = true;
    try {
      return await work();
    } finally {
      changing = false;
    }
  }

  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function found() {
    attempt = 0;
    stopTimer();
    if (store.get().reach.status === 'offline') store.set({ reach: ONLINE });
  }

  function lost(reason: Offline['cause']) {
    const { reach, current } = store.get();
    const cause = current.status === 'connected' && current.client.account ? 'home' : reason;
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
      if (mine !== era) throw new Error('This connection has closed.');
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

  async function loadLocal(saved: Saved) {
    const scope = accountScope(saved.url, saved.account);
    const drafts = createUnsent(vault, scope);
    const key = CHOICE + scope;
    const [choice] = await Promise.all([vault.read(key).catch(() => null), drafts.restore()]);
    selection = parseSaved(Selection, choice) ?? null;
    choiceKey = key;
    unsent = drafts;
  }

  function become(saved: Saved | undefined) {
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
    get unsent() {
      return unsent;
    },
    get selection() {
      return selection;
    },
    rememberChoice(value) {
      const key = choiceKey;
      selection = value;
      savingChoice = savingChoice.then(() => (value ? vault.write(key, JSON.stringify(value)) : vault.remove(key))).catch(() => {});
    },
    restore: () => changing ? Promise.resolve() : change(async () => {
      const saved = parseSaved(Saved, await vault.read(SAVED_AS).catch(() => null));
      if (saved?.account) {
        try {
          const client = new DaemonClient({ ...saved, ...network });
          if (!(await canRestoreSession(client))) {
            await resetDevice?.();
            await vault.remove(SAVED_AS);
            return become(undefined);
          }
        } catch {
          return become(undefined);
        }
      }
      if (saved) await loadLocal(saved);
      become(saved);
    }),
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
    connect: ({ url, token }) => change(async () => {
      const { current } = store.get();
      if (current.status === 'connected' && current.client.account) throw new DaemonError('rejected', 'Sign out first.');
      await vault.write(SAVED_AS, JSON.stringify({ url, token }));
      if (current.status === 'connected' && current.client.url !== url) {
        await unsent.clear();
        unsent = createUnsent(vault);
      }
      become({ url, token });
    }),
    signIn: (server, email, password) => change(async () => {
      if (store.get().current.status === 'connected') throw new DaemonError('rejected', 'Sign out first.');
      const saved = await login(network.fetch, server, email, password);
      try {
        await resetDevice?.();
        await vault.write(SAVED_AS, JSON.stringify(saved));
      } catch {
        await revoke(new DaemonClient({ ...saved, ...network }));
        throw new DaemonError('rejected', 'Could not save the session. Unlock the phone and try again.');
      }
      await loadLocal(saved);
      become(saved);
    }),
    forget: () => change(async () => {
      const { current } = store.get();
      await resetDevice?.();
      const revoked = current.status === 'connected' && current.client.account ? await revoke(current.client) : true;
      await savingChoice;
      await Promise.all([vault.remove(SAVED_AS), vault.remove(choiceKey), unsent.clear()]);
      selection = null;
      choiceKey = CHOICE;
      unsent = createUnsent(vault);
      become(undefined);
      return revoked;
    }),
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
