import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { createPolled } from "../../ui/polled";
import { client, type BoxesClient } from "./client";

const STARTING_POLL_MS = 500;
const IDLE_POLL_MS = 5_000;

const polled = createPolled(() => client.overview(), (hosts) => (hosts?.some(({ boxes }) => boxes.some(({ state }) => state === "starting")) ? STARTING_POLL_MS : IDLE_POLL_MS));

export async function change(run: (boxes: BoxesClient) => Promise<void>): Promise<void> {
  try {
    await run(client);
  } finally {
    await polled.refresh();
  }
}

export const changeOrTell = (run: (boxes: BoxesClient) => Promise<void>) => change(run).catch((error: unknown) => toast(troubleOf(error)));

export const { usePolling, useTrouble } = polled;
export const useHosts = () => polled.useValue((hosts) => hosts);
