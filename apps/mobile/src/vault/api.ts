import { z } from 'zod';
import type { DaemonClient } from '../api/client';

/** The computer can ask its user to unlock the keyring first. */
export const UNLOCK_MS = 75_000;
export const LONG_MS = 180_000;

const Address = z.object({ street: z.string(), street2: z.string(), city: z.string(), region: z.string(), postalCode: z.string(), country: z.string() });
export type Address = z.infer<typeof Address>;

const common = { id: z.string(), title: z.string(), isWeak: z.boolean(), lastUsed: z.object({ by: z.string(), at: z.string() }).nullable() };
const Entry = z.discriminatedUnion('category', [
  z.object({ ...common, category: z.literal('api_key'), provider: z.string().nullable() }),
  z.object({ ...common, category: z.literal('login'), url: z.string(), username: z.string(), hasTotp: z.boolean() }),
  z.object({ ...common, category: z.literal('contact'), email: z.string(), phone: z.string(), shipping: Address.nullable(), billing: Address.nullable() }),
  z.object({ ...common, category: z.literal('card'), last4: z.string(), cardholder: z.string(), expiry: z.string(), billingZip: z.string() }),
]);
export type Entry = z.infer<typeof Entry>;
export type Category = Entry['category'];

const Preset = z.object({ id: z.string(), label: z.string(), keyName: z.string(), keysPage: z.string() });
export type Preset = z.infer<typeof Preset>;
export const Listing = z.object({ entries: z.array(Entry), presets: z.array(Preset) });
export type Listing = z.infer<typeof Listing>;

export const KeyTest = z.object({ result: z.enum(['works', 'refused', 'unknown']), message: z.string() });
export type KeyTest = z.infer<typeof KeyTest>;
export const Code = z.object({ code: z.string(), secondsLeft: z.number(), period: z.number() });
export type Code = z.infer<typeof Code>;

const ImportRow = z.object({ index: z.number(), title: z.string(), detail: z.string(), status: z.enum(['new', 'changed', 'duplicate', 'skipped']), note: z.string(), isSuggested: z.boolean() });
export type ImportRow = z.infer<typeof ImportRow>;
export const Preview = z.object({ source: z.enum(['env', '1password', 'bitwarden', 'chrome']), rows: z.array(ImportRow) });
export type Preview = z.infer<typeof Preview>;
export const Saved = z.object({ added: z.number(), updated: z.number(), unchanged: z.number() });
export type Saved = z.infer<typeof Saved>;

const at = (id: string) => `/v1/vault/entries/${encodeURIComponent(id)}`;

/** The Vault on the computer. No answer holds a saved secret, and the phone keeps none. */
export const vaultCalls = ({ request }: Pick<DaemonClient, 'request'>) => ({
  list: () => request('/v1/vault', Listing, { timeoutMs: UNLOCK_MS }),
  add: (entry: object) => request('/v1/vault/entries', z.unknown(), { method: 'POST', body: entry, timeoutMs: UNLOCK_MS }),
  change: (id: string, change: object) => request(at(id), z.unknown(), { method: 'PATCH', body: change, timeoutMs: UNLOCK_MS }),
  remove: (id: string) => request(at(id), z.unknown(), { method: 'DELETE', timeoutMs: UNLOCK_MS }),
  test: (id: string) => request(`${at(id)}/test`, KeyTest, { method: 'POST', body: {} }),
  code: (id: string) => request(`${at(id)}/code`, Code),
  preview: (text: string) => request('/v1/vault/import/preview', Preview, { method: 'POST', body: { text }, timeoutMs: LONG_MS }),
  /** `replace` has the chosen rows that the preview showed as a change, so nothing saved later is written over. */
  import: (text: string, rows: readonly number[], replace: readonly number[]) => request('/v1/vault/import', Saved, { method: 'POST', body: { text, rows, replace }, timeoutMs: LONG_MS }),
  backup: async (passphrase: string) => (await request('/v1/vault/backup', z.object({ bundle: z.string() }), { method: 'POST', body: { passphrase }, timeoutMs: LONG_MS })).bundle,
  restore: (bundle: string, passphrase: string) => request('/v1/vault/restore', Saved, { method: 'POST', body: { bundle, passphrase }, timeoutMs: LONG_MS }),
});
export type VaultCalls = ReturnType<typeof vaultCalls>;
