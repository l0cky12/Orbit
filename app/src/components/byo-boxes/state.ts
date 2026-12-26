import { isChanging } from "../../core/byo-boxes";
import { createPolled } from "../../ui/polled";
import { client } from "./client";

const CHANGING_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;

const polled = createPolled(() => client.overview(), (clouds) => (clouds?.some(isChanging) ? CHANGING_POLL_MS : IDLE_POLL_MS));

/** Shows the boxes as they are after the change, also when the change failed halfway. */
export async function change(run: Promise<unknown>): Promise<void> {
  try {
    await run;
  } finally {
    await polled.refresh();
  }
}

export const { refresh, usePolling, useTrouble } = polled;
export const useClouds = () => polled.useValue((clouds) => clouds);
