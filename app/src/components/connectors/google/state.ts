import { useEffect } from "react";
import type { GoogleOverview } from "../../../core/google/types";
import { createStore, useStore } from "../../../lib/store";
import { troubleOf } from "../../../native/bridge";
import { toast } from "../../../ui/overlay-state";
import { google, type GoogleClient } from "./client";

const WAITING_POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;

interface Shown {
  readonly overview: GoogleOverview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

let newest: Promise<unknown> = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
function show(asked: Promise<GoogleOverview>): Promise<void> {
  newest = asked;
  return asked.then(
    (overview) => void (asked === newest && shown.set({ overview, trouble: null })),
    (error: unknown) => void (asked === newest && shown.set({ trouble: troubleOf(error) })),
  );
}

const refresh = () => show(google.overview());

export async function changeGoogle(run: (client: GoogleClient) => Promise<unknown>): Promise<void> {
  await run(google).catch((error: unknown) => toast(troubleOf(error)));
  await refresh();
}

export function useGoogle(): Shown {
  const pause = useStore(shown, ({ overview }) => (overview?.login?.state === "pending" ? WAITING_POLL_MS : IDLE_POLL_MS));
  useEffect(() => {
    void refresh();
    const polls = window.setInterval(() => void refresh(), pause);
    return () => clearInterval(polls);
  }, [pause]);
  return useStore(shown, (value) => value);
}
