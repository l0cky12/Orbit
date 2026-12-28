import { useEffect } from "react";
import type { GoogleLogin, GoogleLoginTarget, GoogleOverview } from "../../../core/google/types";
import { createStore, useStore } from "../../../lib/store";
import { troubleOf } from "../../../native/bridge";
import { toast } from "../../../ui/overlay-state";
import { routineSuggestions } from "../../../ui/session";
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

let starting: Promise<void> | null = null;
const refresh = () => starting ?? show(google.overview());

export function signIn(service: GoogleLoginTarget, account?: string) {
  const { overview } = shown.get();
  if (!overview || starting || overview.login?.state === "pending") return;
  routineSuggestions?.invalidate();
  const attempt = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const login: GoogleLogin = { service, attempt, account: account ?? null, state: "pending", url: null, error: null };
  shown.set({ overview: { ...overview, login } });
  const request = google.startLogin(service, attempt, account).catch((error: unknown) => {
    toast(troubleOf(error));
    return google.overview().catch(() => overview);
  });
  starting = show(request).finally(() => {
    starting = null;
  });
}

export function cancelSignIn(login: GoogleLogin) {
  return changeGoogle(async (client) => {
    await starting;
    if (shown.get().overview?.login?.attempt === login.attempt) await client.cancelLogin(login.attempt ?? undefined);
  });
}

export async function changeGoogle(run: (client: GoogleClient) => Promise<unknown>): Promise<void> {
  routineSuggestions?.invalidate();
  await run(google).catch((error: unknown) => toast(troubleOf(error)));
  await refresh();
}

export function useGoogle(active = true): Shown {
  const pause = useStore(shown, ({ overview }) => (overview?.login?.state === "pending" ? WAITING_POLL_MS : IDLE_POLL_MS));
  useEffect(() => {
    if (!active) return;
    void refresh();
    const polls = window.setInterval(() => void refresh(), pause);
    return () => clearInterval(polls);
  }, [active, pause]);
  return useStore(shown, (value) => value);
}
