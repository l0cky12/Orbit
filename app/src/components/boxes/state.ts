import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { createPolled } from "../../ui/polled";
import { mode } from "../../ui/session";
import { client, type BoxesClient } from "./client";

const STARTING_POLL_MS = 1_500;
const IDLE_POLL_MS = 5_000;

const polled = createPolled(
  async () => {
    // An older Home has no such endpoint. Everything else on the page still works with it.
    const network = mode.kind === "home" ? client.network().catch(() => null) : null;
    const [hosts, placement] = await Promise.all([client.overview(), client.placement()]).catch((error: unknown) => {
      // An older Skydocked Cloud keeps this whole path to itself.
      throw /no such workspace endpoint/.test(troubleOf(error)) ? new Error("Skydocked Cloud needs an update before your Home can use hosts on your network.") : error;
    });
    return { hosts, placement, network: await network };
  },
  (data) => data?.hosts.some(({ boxes }) => boxes.some(({ state }) => state === "starting")) ? STARTING_POLL_MS : IDLE_POLL_MS,
);

export async function change(run: (boxes: BoxesClient) => Promise<void>): Promise<void> {
  try {
    await run(client);
  } finally {
    await polled.refresh();
  }
}

export const changeOrTell = (run: (boxes: BoxesClient) => Promise<void>) => change(run).catch((error: unknown) => toast(troubleOf(error)));

export const { usePolling, useTrouble } = polled;
export const useOverview = () => polled.useValue((data) => data);
