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
const Delivery = z.object({ turnId: z.string(), text: z.string(), problem: z.string().nullable(), replyTo: z.string().optional(), selection: Selection.optional() });
const SavedUnsent = z.record(z.string(), Delivery.extend({ more: Delivery.array().optional() }));
const DRAFTS_AS = 'orbit.drafts';
const SavedDrafts = z.record(z.string(), z.object({ text: z.string(), replaces: z.string().optional(), id: z.string().optional(), followUpId: z.string().optional(), replyTo: z.string().optional() }));
/** Typing waits this long before the draft goes to the keychain, and the last words go at once when the app leaves the front. */
const DRAFT_SAVE_MS = 400;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** The relay answers with this status when Skydocked on the computer does not. */
const ORBIT_STOPPED = 502;
/** Answers about the session itself. A 401 there is handled by whoever asked. */
const ACCOUNT_PATHS = ['/v1/home/account', '/v1/home/session'];

export const NEW_CHAT = 'new';

export type Vault = { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
export type Checked = { ok: true; url: string; token: string; tookMs: number; version: string | undefined } | { ok: false; problem: string };
export type ConnectionState = { status: 'loading' } | { status: 'none' } | { status: 'connected'; client: DaemonClient; token: string };
export type Offline = { status: 'offline'; cause: 'unreachable' | 'stopped' | 'home'; isChecking: boolean };
export type Reach = { status: 'online' } | Offline;
/** Whether what is on screen is also in the keychain of the phone. */
export type Saving = 'saved' | 'saving' | 'failed';
/**
 * Text that you typed and did not send. `replaces` names an earlier send of an edited message, which may have reached Skydocked.
 * `id` is the id that a room message got when you tapped Send, so that sending it again after a restart is dropped by Skydocked if it arrived.
 */
export type Draft = { text: string; replaces?: string; id?: string; followUpId?: string; replyTo?: string };
export type Kept<T> = {
  store: Store<{ byChat: Readonly<Record<string, T>>; saving: Saving }>;
  keep(chat: string, value: T | null): void;
  restore(): Promise<void>;
  /** Writes at once what waits to be written, and tries again after a failure. */
  flush(): Promise<void>;
  clear(): Promise<void>;
};
export type Unsent = Kept<Outgoing>;
export type Drafts = Kept<Draft>;
export type Connection = {
  store: Store<{ current: ConnectionState; reach: Reach; ended: boolean }>;
  /** Messages that did not reach the computer yet, by conversation, kept on the phone until they do or you delete them. */
  readonly unsent: Unsent;
  /** What you typed in a conversation and did not send, kept on the phone for this account only. Nothing here goes to Skydocked until you send it. */
  readonly drafts: Drafts;
  restore(): Promise<void>;
  check(address: string, token: string): Promise<Checked>;
  connect(checked: Extract<Checked, { ok: true }>): Promise<void>;
  signIn(server: string, email: string, password: string): Promise<void>;
  forget(): Promise<boolean>;
  /** Signs out of a Skydocked Cloud session that Cloud already ended, and keeps the drafts and unsent messages of the account for the next sign-in. */
  endSession(): Promise<void>;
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

/** A map from conversation to a value, saved in the keychain under `key`, with the state of that saving. */
function createKept<T>(vault: Vault, key: string, schema: z.ZodType<Record<string, T>>, delayMs: number): Kept<T> {
  let closed = false;
  const store = createStore<{ byChat: Readonly<Record<string, T>>; saving: Saving }>({ byChat: {}, saving: 'saved' });
  let saving = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waits = false;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    waits = false;
    const text = JSON.stringify(store.get().byChat);
    saving = saving.then(async () => {
      if (closed) return;
      try {
        await vault.write(key, text);
        // Newer text waits for its own write, so only the last write says that all is saved.
        if (!waits && JSON.stringify(store.get().byChat) === text) store.set({ saving: 'saved' });
      } catch {
        store.set({ saving: 'failed' });
      }
    });
    return saving;
  };
  return {
    store,
    keep(chat, value) {
      if (closed) return;
      const others = Object.fromEntries(Object.entries(store.get().byChat).filter(([name]) => name !== chat));
      store.set({ byChat: value ? { ...others, [chat]: value } : others, saving: 'saving' });
      waits = true;
      clearTimeout(timer);
      if (delayMs <= 0) void write();
      else timer = setTimeout(() => void write(), delayMs);
    },
    async restore() {
      store.set({ byChat: parseSaved(schema, await vault.read(key).catch(() => null)) ?? {}, saving: 'saved' });
    },
    flush() {
      if (!closed && (waits || store.get().saving === 'failed')) void write();
      return saving;
    },
    async clear() {
      closed = true;
      clearTimeout(timer);
      store.set({ byChat: {}, saving: 'saved' });
      await saving;
      await vault.remove(key);
    },
  };
}

export const createUnsent = (vault: Vault, scope = ''): Unsent => createKept(vault, UNSENT_AS + scope, SavedUnsent, 0);
export const createDrafts = (vault: Vault, scope = '', delayMs = DRAFT_SAVE_MS): Drafts => createKept(vault, DRAFTS_AS + scope, SavedDrafts, delayMs);

type Options = Network & { vault: Vault; resetDevice?: () => Promise<void>; now?: () => number; random?: () => number; draftSaveMs?: number };

export function createConnection({ vault, resetDevice, now = Date.now, random = Math.random, draftSaveMs = DRAFT_SAVE_MS, ...network }: Options): Connection {
  const store = createStore<{ current: ConnectionState; reach: Reach; ended: boolean }>({ current: { status: 'loading' }, reach: ONLINE, ended: false });
  let unsent = createUnsent(vault);
  let drafts = createDrafts(vault, '', draftSaveMs);
  let choiceKey = CHOICE;
  let selection: Selection | null = null;
  let savingChoice = Promise.resolve();
  let changing = false;
  let era = 0;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isInFront = true;
  let isChecking = false;
  let isVerifying = false;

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
   * Every answer from Skydocked shows that the computer is there. A relay identity or a Cloud account response alone
   * cannot prove the host is running. A request that was stopped, by its caller or by its time limit, says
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
      const { current } = store.get();
      const home = current.status === 'connected' && current.client.account;
      const path = new URL(url).pathname;
      if (reply.status === ORBIT_STOPPED || (home && reply.status === 503)) lost('stopped');
      else if (path !== '/identity' && !(home && ACCOUNT_PATHS.includes(path))) found();
      if (reply.status === 401 && !changing && !ACCOUNT_PATHS.includes(path)) void verifySession(mine);
      return reply;
    };

  /** A 401 may come from a session that Cloud ended, or from one bad moment. Only the account check decides which. */
  async function verifySession(mine: number) {
    const { current } = store.get();
    if (isVerifying || mine !== era || current.status !== 'connected' || !current.client.account) return;
    isVerifying = true;
    try {
      if (!(await canRestoreSession(current.client)) && mine === era) await end();
    } catch {
      // A change in progress decides by itself.
    } finally {
      isVerifying = false;
    }
  }

  async function loadLocal(saved: Saved) {
    const scope = accountScope(saved.url, saved.account);
    const kept = createUnsent(vault, scope);
    const typed = createDrafts(vault, scope, draftSaveMs);
    const key = CHOICE + scope;
    const [choice] = await Promise.all([vault.read(key).catch(() => null), kept.restore(), typed.restore()]);
    selection = parseSaved(Selection, choice) ?? null;
    choiceKey = key;
    unsent = kept;
    drafts = typed;
  }

  /** The phone has no connection, so nothing of the account in use stays in memory, and nothing of it shows to the next sign-in. */
  async function leaveScope() {
    await Promise.all([unsent.flush(), drafts.flush()]);
    selection = null;
    choiceKey = CHOICE;
    unsent = createUnsent(vault);
    drafts = createDrafts(vault, '', draftSaveMs);
  }

  function become(saved: Saved | undefined) {
    era += 1;
    attempt = 0;
    stopTimer();
    const current: ConnectionState = saved
      ? { status: 'connected', client: new DaemonClient({ ...saved, randomBytes: network.randomBytes, fetch: watched(era) }), token: saved.token }
      : { status: 'none' };
    store.set({ current, reach: ONLINE, ended: saved ? false : store.get().ended });
  }

  const end = () => change(async () => {
    const { current } = store.get();
    if (current.status !== 'connected' || !current.client.account) return;
    await resetDevice?.();
    await vault.remove(SAVED_AS);
    await savingChoice;
    await leaveScope();
    become(undefined);
    store.set({ ended: true });
  });

  function reconnect() {
    attempt = 0;
    void probe();
  }

  return {
    store,
    get unsent() {
      return unsent;
    },
    get drafts() {
      return drafts;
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
            become(undefined);
            return store.set({ ended: true });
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
      if (current.status === 'connected' && current.client.url !== url && store.get().reach.status === 'online') {
        await current.client.pauseFollowUps().catch(() => {});
      }
      await vault.write(SAVED_AS, JSON.stringify({ url, token }));
      if (current.status === 'connected' && current.client.url !== url) {
        await Promise.all([unsent.clear(), drafts.clear()]);
        unsent = createUnsent(vault);
        drafts = createDrafts(vault, '', draftSaveMs);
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
      if (current.status === 'connected' && !current.client.account && store.get().reach.status === 'online') await current.client.pauseFollowUps().catch(() => {});
      const revoked = current.status === 'connected' && current.client.account ? await revoke(current.client) : true;
      await savingChoice;
      await Promise.all([vault.remove(SAVED_AS), vault.remove(choiceKey), unsent.clear(), drafts.clear()]);
      selection = null;
      choiceKey = CHOICE;
      unsent = createUnsent(vault);
      drafts = createDrafts(vault, '', draftSaveMs);
      become(undefined);
      store.set({ ended: false });
      return revoked;
    }),
    endSession: end,
    reconnect,
    pause() {
      isInFront = false;
      stopTimer();
      void unsent.flush();
      void drafts.flush();
    },
    resume() {
      isInFront = true;
      void unsent.flush();
      void drafts.flush();
      reconnect();
    },
  };
}
