import { useEffect } from "react";
import type { SlackOverview } from "../../../core/slack/types";
import { createStore, useStore } from "../../../lib/store";
import { troubleOf } from "../../../native/bridge";
import { toast } from "../../../ui/overlay-state";
import { coalescePoll } from "../../../ui/polled";
import { slack, type SlackClient } from "./client";

const SETTLING_POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;

interface Shown {
  readonly overview: SlackOverview | null;
  readonly trouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null });

let newest: Promise<unknown> = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
function refresh(): Promise<void> {
  const asked = slack.overview();
  newest = asked;
  return asked.then(
    (overview) => void (asked === newest && shown.set({ overview, trouble: null })),
    (error: unknown) => void (asked === newest && shown.set({ trouble: troubleOf(error) })),
  );
}

export async function changeSlack(run: (client: SlackClient) => Promise<unknown>): Promise<void> {
  try {
    await run(slack);
  } finally {
    await refresh();
  }
}

export const changeSlackOrTell = (run: (client: SlackClient) => Promise<unknown>) => void changeSlack(run).catch((error: unknown) => toast(troubleOf(error)));

const pollOverview = coalescePoll(refresh);

export function useSlack(poll = true): Shown {
  const pause = useStore(shown, ({ overview }) => (overview?.workspaces.some(({ state }) => state === "connecting") ? SETTLING_POLL_MS : IDLE_POLL_MS));
  useEffect(() => {
    if (!poll) return;
    pollOverview();
    const polls = window.setInterval(pollOverview, pause);
    return () => clearInterval(polls);
  }, [pause, poll]);
  return useStore(shown, (value) => value);
}
