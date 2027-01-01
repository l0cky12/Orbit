import type { ImportPreview, KeyTest, LoginCode, Saved, VaultClient, VaultOverview } from "../../core/vault";
import { agentdCall } from "../../native/agentd-call";
import { selectClient, shell } from "../../native/bridge";
import { sampleVault } from "./sample";

const desktopVault: VaultClient = {
  overview: shell.vaultOverview,
  setLocked: shell.setVaultLock,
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

export function agentdVault(send?: typeof fetch): VaultClient {
  const call = agentdCall("/v1/vault", send);
  const at = (id: string) => `/entries/${encodeURIComponent(id)}`;
  return {
    overview: () => call<VaultOverview>("GET", ""),
    setLocked: async (locked) => void (await call("PUT", "/lock", { locked })),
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

export const localVault = selectClient<VaultClient>(desktopVault, sampleVault, agentdVault);
