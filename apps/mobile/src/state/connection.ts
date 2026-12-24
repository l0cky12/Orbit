import { z } from 'zod';
import { parseAddress } from '../api/address';
import { DaemonClient, problemText, type Network } from '../api/client';
import { createStore, type Store } from './store';

const SAVED_AS = 'orbit.connection';
const Saved = z.object({ url: z.string(), token: z.string() });

export type Vault = { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
export type Checked = { ok: true; url: string; token: string; tookMs: number; version: string | undefined } | { ok: false; problem: string };
export type ConnectionState = { status: 'loading' } | { status: 'none' } | { status: 'connected'; client: DaemonClient; token: string };
export type Connection = {
  store: Store<{ current: ConnectionState }>;
  restore(): Promise<void>;
  check(address: string, token: string): Promise<Checked>;
  connect(checked: Extract<Checked, { ok: true }>): Promise<void>;
  forget(): Promise<void>;
};

const TOKEN = /^[\x21-\x7e]+$/;

export function createConnection({ vault, now = Date.now, ...network }: Network & { vault: Vault; now?: () => number }): Connection {
  const store = createStore<{ current: ConnectionState }>({ current: { status: 'loading' } });
  const connected = (url: string, token: string): ConnectionState => ({ status: 'connected', client: new DaemonClient({ url, token, ...network }), token });

  return {
    store,
    async restore() {
      const text = await vault.read(SAVED_AS).catch(() => null);
      let saved: z.infer<typeof Saved> | undefined;
      try {
        saved = Saved.safeParse(JSON.parse(text ?? 'null')).data;
      } catch {
        saved = undefined;
      }
      store.set({ current: saved ? connected(saved.url, saved.token) : { status: 'none' } });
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
      await vault.write(SAVED_AS, JSON.stringify({ url, token }));
      store.set({ current: connected(url, token) });
    },
    async forget() {
      await vault.remove(SAVED_AS);
      store.set({ current: { status: 'none' } });
    },
  };
}
