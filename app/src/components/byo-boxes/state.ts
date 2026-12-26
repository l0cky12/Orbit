import { useEffect } from "react";
import { isChanging, type Cloud } from "../../core/byo-boxes";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { client } from "./client";

const CHANGING_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;

interface Shown {
  readonly clouds: readonly Cloud[] | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ clouds: null, trouble: null });

let newest = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. An older call waits for it. */
export function refresh(): Promise<void> {
  const mine: Promise<void> = client
    .overview()
    .then(
      (clouds) => ({ clouds, trouble: null }),
      (error: unknown) => ({ trouble: troubleOf(error) }),
    )
    .then((answer) => (mine === newest ? shown.set(answer) : newest));
  newest = mine;
  return mine;
}

/** Shows the boxes as they are after the change, also when the change failed halfway. */
export async function change(run: Promise<unknown>): Promise<void> {
  try {
    await run;
  } finally {
    await refresh();
  }
}

export function usePolling() {
  const pause = useStore(shown, ({ clouds }) => (clouds?.some(isChanging) ? CHANGING_POLL_MS : IDLE_POLL_MS));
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
}

export const useClouds = () => useStore(shown, ({ clouds }) => clouds);
export const useTrouble = () => useStore(shown, ({ trouble }) => trouble);
