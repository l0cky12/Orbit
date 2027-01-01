import { useEffect } from "react";
import { explain, type VaultOverview } from "../../core/vault";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { vault } from "./client";

const POLL_MS = 15_000;

interface Shown {
  readonly overview: VaultOverview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

export const readable = (error: unknown) => explain(troubleOf(error));

let newest: Promise<unknown> = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
async function refresh(): Promise<void> {
  const asked = vault.overview();
  newest = asked;
  const answer = await asked.then((overview) => ({ overview, trouble: null }), (error: unknown) => ({ overview: null, trouble: readable(error) }));
  if (asked === newest) shown.set(answer);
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
    void refresh();
    const polls = window.setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(polls);
  }, []);
  return useStore(shown, (value) => value);
}
