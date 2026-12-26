import type { ImportPreview, KeyTest, LoginCode, Saved, VaultClient, VaultOverview } from "../../core/vault";
import { isNative, shell } from "../../native/bridge";
import { sampleVault } from "./sample";

const desktopVault: VaultClient = {
  overview: shell.vaultOverview,
  add: (category, fields) => shell.addVaultEntry({ category, ...fields }),
  update: shell.updateVaultEntry,
  remove: shell.deleteVaultEntry,
  test: shell.testVaultKey,
  code: shell.vaultCode,
  previewImport: shell.previewVaultImport,
  importRows: shell.importToVault,
  backUp: shell.backUpVault,
  restore: shell.restoreVault,
};

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdVault(send: typeof fetch = (...request) => fetch(...request)): VaultClient {
  async function call<T>(method: string, path = "", body?: unknown): Promise<T> {
    const response = await send(`/v1/vault${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  const at = (id: string) => `/entries/${encodeURIComponent(id)}`;
  return {
    overview: () => call<VaultOverview>("GET"),
    add: async (category, fields) => void (await call("POST", "/entries", { category, ...fields })),
    update: async (id, change) => void (await call("PATCH", at(id), change)),
    remove: async (id) => void (await call("DELETE", at(id))),
    test: (id) => call<KeyTest>("POST", `${at(id)}/test`, {}),
    code: (id) => call<LoginCode>("GET", `${at(id)}/code`),
    previewImport: (text) => call<ImportPreview>("POST", "/import/preview", { text }),
    importRows: (text, rows, replace) => call<Saved>("POST", "/import", { text, rows, replace }),
    backUp: async (passphrase) => (await call<{ bundle: string }>("POST", "/backup", { passphrase })).bundle,
    restore: (bundle, passphrase) => call<Saved>("POST", "/restore", { bundle, passphrase }),
  };
}

export const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

function chooseVault(): VaultClient {
  if (isNative) return desktopVault;
  return isSimulated ? sampleVault() : agentdVault();
}

export const vault = chooseVault();
