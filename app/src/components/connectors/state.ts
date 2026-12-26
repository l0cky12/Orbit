import { useEffect } from "react";
import type { Connector } from "../../core/connectors/types";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { createPolled } from "../../ui/polled";
import { client, type ConnectorsClient } from "./client";
import { titleOf } from "./words";

const BUSY_POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;
const HEALTH_CHECK_MS = 30_000;

const isBusy = ({ status, login }: Connector) => status === "connecting" || login?.state === "pending";
const isCheckable = ({ enabled, status }: Connector) => enabled && status !== "connecting";

const polled = createPolled(() => client.overview(), (overview) => (overview?.connectors.some(isBusy) ? BUSY_POLL_MS : IDLE_POLL_MS));

function show(changed: Connector): void {
  const overview = polled.get();
  if (!overview) return;
  const isKnown = overview.connectors.some(({ name }) => name === changed.name);
  const connectors = isKnown ? overview.connectors.map((old) => (old.name === changed.name ? changed : old)) : [...overview.connectors, changed];
  polled.show({ ...overview, connectors });
}

/** Shows the answer to the change at once, so an old "Connected" does not stay when the refresh after it fails. */
export async function change<T extends Connector | void>(run: (connected: ConnectorsClient) => Promise<T>): Promise<T> {
  try {
    const answer = await run(client);
    if (answer) show(answer);
    return answer;
  } finally {
    await polled.refresh();
  }
}

export const changeOrTell = (run: (connected: ConnectorsClient) => Promise<Connector | void>) => void change(run).catch((error: unknown) => toast(troubleOf(error)));

async function checkAll(connected: ConnectorsClient) {
  const { connectors } = await connected.overview();
  await Promise.allSettled(connectors.filter(isCheckable).map(({ name }) => connected.check(name)));
}

export function usePolling() {
  polled.usePolling();
  useEffect(() => {
    const check = () => void change(checkAll).catch(() => {});
    check();
    const checks = window.setInterval(check, HEALTH_CHECK_MS);
    return () => clearInterval(checks);
  }, []);
}

export const useOverview = () => polled.useValue((overview) => overview);
export const { useTrouble } = polled;
export const useConnector = (name: string) => polled.useValue((overview) => overview?.connectors.find((connector) => connector.name === name));

export const connectorNow = (name: string) => polled.get()?.connectors.find((connector) => connector.name === name);

export function titleFor(name: string): string {
  const connector = connectorNow(name);
  return connector ? titleOf(connector, polled.get()?.presets ?? []) : name;
}
