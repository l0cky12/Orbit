import type { ImportPreview, KeyTest, LoginCode, Saved, VaultClient, VaultOverview } from "../../core/vault";
import { createStore } from "../../lib/store";
import { shell, troubleOf } from "../../native/bridge";

export const access = createStore<{ session: string | null }>({ session: null });
let expiry: number | undefined;

export async function unlock(passphrase: string) {
  const { session } = await shell.homeVault<{ session: string }>({ action: "unlock", passphrase });
  if (!session) throw new Error("Update your Home server to use Vault.");
  access.set({ session });
  window.clearTimeout(expiry);
  expiry = window.setTimeout(() => access.set({ session: null }), 15 * 60_000);
}

export async function lock() {
  const { session } = access.get();
  access.set({ session: null });
  window.clearTimeout(expiry);
  if (session) await shell.homeVault({ action: "lock", session });
}

async function run<T>(action: string, fields: object = {}): Promise<T> {
  const { session } = access.get();
  if (!session) throw new Error("Unlock Home Vault first.");
  try {
    const result = await shell.homeVault<T>({ action, session, ...fields });
    if (access.get().session !== session) throw new Error("Unlock Home Vault again.");
    return result;
  } catch (error) {
    if (troubleOf(error).includes("Home Vault is locked") && access.get().session === session) access.set({ session: null });
    throw error;
  }
}

export const homeVault: VaultClient = {
  overview: () => run<VaultOverview>("list"),
  setLocked: async (locked) => {
    if (!locked) throw new Error("Enter your passphrase to unlock Home Vault.");
    await lock();
  },
  add: async (category, fields) => void await run("add", { entry: { category, ...fields } }),
  update: (id, change) => run<void>("update", { id, change }),
  remove: (id) => run<void>("remove", { id }),
  test: (id) => run<KeyTest>("test", { id }),
  code: (id) => run<LoginCode>("code", { id }),
  previewImport: (text) => run<ImportPreview>("preview", { text }),
  importRows: (text, rows, replace) => run<Saved>("import", { text, rows, replace }),
  backUp: async (passphrase) => (await run<{ bundle: string }>("backup", { passphrase })).bundle,
  restore: (bundle, passphrase) => run<Saved>("restore", { bundle, passphrase }),
};
