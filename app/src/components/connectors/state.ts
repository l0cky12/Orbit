import { useEffect } from "react";
import type { Connector, Overview } from "../../core/connectors/types";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { client, type ConnectorsClient } from "./client";
import { titleOf } from "./words";

const BUSY_POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;
const HEALTH_CHECK_MS = 30_000;

interface Shown {
  readonly overview: Overview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

let newest = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. An older call waits for it. */
function refresh(): Promise<void> {
  const mine: Promise<void> = client
    .overview()
    .then(
      (overview) => ({ overview, trouble: null }),
      (error: unknown) => ({ trouble: troubleOf(error) }),
    )
    .then((answer) => (mine === newest ? shown.set(answer) : newest));
  newest = mine;
  return mine;
}

function show(changed: Connector): void {
  const { overview } = shown.get();
  if (!overview) return;
  const isKnown = overview.connectors.some(({ name }) => name === changed.name);
  const connectors = isKnown ? overview.connectors.map((old) => (old.name === changed.name ? changed : old)) : [...overview.connectors, changed];
  shown.set({ overview: { ...overview, connectors } });
}

/** Shows the answer to the change at once, so an old "Connected" does not stay when the refresh after it fails. */
export async function change<T extends Connector | void>(run: (connected: ConnectorsClient) => Promise<T>): Promise<T> {
  try {
    const answer = await run(client);
    if (answer) show(answer);
    return answer;
  } finally {
    await refresh();
  }
}

export const changeOrTell = (run: (connected: ConnectorsClient) => Promise<Connector | void>) => void change(run).catch((error: unknown) => toast(troubleOf(error)));

const isBusy = ({ status, login }: Connector) => status === "connecting" || login?.state === "pending";
const isCheckable = ({ enabled, status }: Connector) => enabled && status !== "connecting";

async function checkAll(connected: ConnectorsClient) {
  const { connectors } = await connected.overview();
  await Promise.allSettled(connectors.filter(isCheckable).map(({ name }) => connected.check(name)));
}

export function usePolling() {
  const pause = useStore(shown, ({ overview }) => (overview?.connectors.some(isBusy) ? BUSY_POLL_MS : IDLE_POLL_MS));
  useEffect(() => {
    let timer = 0;
    let watching = true;
    const poll = async () => {
      await refresh();
      if (watching) timer = window.setTimeout(poll, pause);
    };
    void poll();
    return () => {
      watching = false;
      clearTimeout(timer);
    };
  }, [pause]);
  useEffect(() => {
    const check = () => void change(checkAll).catch(() => {});
    check();
    const checks = window.setInterval(check, HEALTH_CHECK_MS);
    return () => clearInterval(checks);
  }, []);
}

export const useOverview = () => useStore(shown, ({ overview }) => overview);
export const useTrouble = () => useStore(shown, ({ trouble }) => trouble);
export const useConnector = (name: string) => useStore(shown, ({ overview }) => overview?.connectors.find((connector) => connector.name === name));

export const connectorNow = (name: string) => shown.get().overview?.connectors.find((connector) => connector.name === name);

export function titleFor(name: string): string {
  const connector = connectorNow(name);
  return connector ? titleOf(connector, shown.get().overview?.presets ?? []) : name;
}
