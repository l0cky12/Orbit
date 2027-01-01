import { useEffect } from "react";
import { explain, type VaultOverview } from "../../core/vault";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { closeMenus, overlays, removeDialog } from "../../ui/overlay-state";
import { mode } from "../../ui/session";
import { access, homeVault } from "./home";
import { localVault } from "./client";

export const vault = mode.kind === "home" ? homeVault : localVault;

const POLL_MS = 15_000;

interface Shown {
  readonly overview: VaultOverview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

function closeVaultDialogs() {
  for (const dialog of overlays.get().dialogs) {
    if (dialog.className?.split(" ").some((name) => ["dialog-vault", "vault-view", "vault-delete"].includes(name))) removeDialog(dialog.id);
  }
  if (overlays.get().menus.some((menu) => menu.className === "vault-menu")) closeMenus();
}

access.subscribe(() => {
  if (mode.kind !== "home") return;
  if (!access.get().session) closeVaultDialogs();
  newest = Promise.resolve();
  shown.set({ overview: null, trouble: null });
});

export const readable = (error: unknown) => explain(troubleOf(error));

let visible = false;
let newest: Promise<unknown> = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
async function refresh(): Promise<void> {
  if (mode.kind === "home" && !visible) return;
  const asked = vault.overview();
  newest = asked;
  const answer = await asked.then((overview) => ({ overview, trouble: null }), (error: unknown) => ({ overview: null, trouble: readable(error) }));
  if (asked !== newest) return;
  if (answer.overview?.locked) closeVaultDialogs();
  shown.set(answer);
}

export async function change<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } finally {
    await refresh();
  }
}

export function useVault(): Shown {
  useEffect(() => {
    visible = true;
    void refresh();
    const polls = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      visible = false;
      clearInterval(polls);
      if (mode.kind === "home") {
        newest = Promise.resolve();
        shown.set({ overview: null, trouble: null });
      }
    };
  }, []);
  return useStore(shown, (value) => value);
}
