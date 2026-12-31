import { useEffect } from "react";
import type { GoogleAccount, GoogleLogin, GoogleOverview, GoogleService, GoogleServiceId } from "../../../core/google/types";
import { createStore, useStore } from "../../../lib/store";
import { troubleOf } from "../../../native/bridge";
import { toast } from "../../../ui/overlay-state";
import { coalescePoll } from "../../../ui/polled";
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

export function otherAccounts(service: GoogleService): GoogleAccount[] {
  const connected = new Set(service.accounts.map(({ id }) => id));
  const accounts = shown.get().overview?.services.flatMap((each) => each.accounts) ?? [];
  return [...new Map(accounts.filter(({ id }) => !connected.has(id)).map((account) => [account.id, account])).values()];
}

export async function renameGoogleAccount(account: string, nickname: string): Promise<void> {
  const overview = await google.rename(account, nickname);
  await show(Promise.resolve(overview));
}

export function signIn(service: GoogleServiceId, account?: string) {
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
    const isShown = () => shown.get().overview?.login?.attempt === login.attempt;
    if (!isShown()) return;
    const cancelled = await client.cancelLogin(login.attempt ?? undefined);
    // Shown now, because a poll can overtake the refresh that follows and leave the cancelled sign-in on the page.
    if (isShown()) await show(Promise.resolve(cancelled));
  });
}

export const finishSignIn = (callbackUrl: string) => changeGoogle((client) => client.finishLogin(callbackUrl));

export async function uninstallGoogle(service: GoogleServiceId): Promise<void> {
  routineSuggestions?.invalidate();
  try {
    await starting;
    await google.uninstall(service);
  } finally {
    await refresh();
  }
}

export async function changeGoogle(run: (client: GoogleClient) => Promise<unknown>): Promise<void> {
  routineSuggestions?.invalidate();
  await run(google).catch((error: unknown) => toast(troubleOf(error)));
  await refresh();
}

const pollOverview = coalescePoll(refresh);

export function useGoogle(active = true): Shown {
  const pause = useStore(shown, ({ overview }) => (overview?.login?.state === "pending" ? WAITING_POLL_MS : IDLE_POLL_MS));
  useEffect(() => {
    if (!active) return;
    pollOverview();
    const polls = window.setInterval(pollOverview, pause);
    return () => clearInterval(polls);
  }, [active, pause]);
  return useStore(shown, (value) => value);
}
