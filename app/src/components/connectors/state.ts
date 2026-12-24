import { useEffect } from "react";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { client, type Connector, type ConnectorsClient, type Overview } from "./client";
import { titleOf } from "./words";

const BUSY_POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;

interface Shown {
  readonly overview: Overview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

let asked = 0;
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
async function refresh() {
  if (!client) return;
  const turn = ++asked;
  const answer = await client.overview().then(
    (overview) => ({ overview, trouble: null }),
    (error: unknown) => ({ trouble: troubleOf(error) }),
  );
  if (turn === asked) shown.set(answer);
}

export async function change<T>(run: (connected: ConnectorsClient) => Promise<T>): Promise<T> {
  if (!client) throw new Error("Connectors are not available here");
  try {
    return await run(client);
  } finally {
    await refresh();
  }
}

export const changeOrTell = (run: (connected: ConnectorsClient) => Promise<unknown>) => void change(run).catch((error: unknown) => toast(troubleOf(error)));

const isBusy = ({ status, login }: Connector) => status === "connecting" || login?.state === "pending";

export function usePolling() {
  useEffect(() => {
    let timer = 0;
    let watching = true;
    const poll = async () => {
      await refresh();
      if (watching) timer = window.setTimeout(poll, shown.get().overview?.connectors.some(isBusy) ? BUSY_POLL_MS : IDLE_POLL_MS);
    };
    void poll();
    return () => {
      watching = false;
      clearTimeout(timer);
    };
  }, []);
}

export const useOverview = () => useStore(shown, ({ overview }) => overview);
export const useTrouble = () => useStore(shown, ({ trouble }) => trouble);
export const useConnector = (name: string) => useStore(shown, ({ overview }) => overview?.connectors.find((connector) => connector.name === name));

export function titleFor(name: string): string {
  const { connectors = [], presets = [] } = shown.get().overview ?? {};
  const connector = connectors.find((each) => each.name === name);
  return connector ? titleOf(connector, presets) : name;
}
