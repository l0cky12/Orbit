import { useEffect } from "react";
import type { GoogleAccount, GoogleLogin, GoogleOverview, GoogleRecipient, GoogleService, GoogleServiceId, GoogleSharing } from "../../../core/google/types";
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
  /** Who may receive Google data. Null until agentd has answered, and a null never counts as a yes. */
  readonly sharing: GoogleSharing | null;
  readonly sharingTrouble: string | null;
}
const shown = createStore<Shown>({ overview: null, trouble: null, sharing: null, sharingTrouble: null });

let newest: Promise<unknown> = Promise.resolve();
/** Only the newest answer is shown, so a slow poll cannot undo a change on the page. */
function show(asked: Promise<GoogleOverview>): Promise<void> {
  newest = asked;
  return asked.then(
    (overview) => void (asked === newest && shown.set({ overview, trouble: null })),
    (error: unknown) => void (asked === newest && shown.set({ trouble: troubleOf(error) })),
  );
}

let newestSharing: Promise<unknown> = Promise.resolve();
function showSharing(asked: Promise<GoogleSharing>): Promise<void> {
  newestSharing = asked;
  return asked.then(
    (sharing) => void (asked === newestSharing && shown.set({ sharing, sharingTrouble: null })),
    (error: unknown) => void (asked === newestSharing && shown.set({ sharing: null, sharingTrouble: troubleOf(error) })),
  );
}

let starting: Promise<void> | null = null;
const refresh = () => starting ?? Promise.all([show(google.overview()), showSharing(google.sharing())]).then(() => undefined);

export function sharingOnConnect({ sharing, sharingTrouble }: Shown) {
  const recipient = sharing?.recipients.find(r => r.id === sharing.shareOnConnect);
  return {
    waiting: !sharing && !sharingTrouble,
    shareWith: recipient?.id,
    note: recipient
      ? `Connecting a Google app lets ${recipient.label} use data from all your Google accounts, including past results, for chats and routines. Stop sharing anytime in Apps.`
      : sharing?.recipients.some(r => r.allowed)
        ? "Only providers with sharing on can receive Google data for chats and routines. Manage access under Google data and AI."
        : undefined,
  };
}

async function putSharing(recipient: string, allowed: boolean): Promise<void> {
  routineSuggestions?.invalidate();
  const sharing = await google.setSharing(recipient, allowed);
  if (sharing.recipients.find(({ id }) => id === recipient)?.allowed !== allowed) {
    throw new Error("Skydocked could not confirm the change. Check sharing in Apps.");
  }
  await showSharing(Promise.resolve(sharing));
}

/** `consented` is what the person read. A changed or missing provider fails instead of granting someone else. */
export async function allowSharing(consented: Pick<GoogleRecipient, "id" | "label">): Promise<void> {
  const asked = google.sharing();
  void showSharing(asked);
  const sharing = await asked;
  const current = sharing.recipients.find(({ id }) => id === consented.id);
  if (current?.label !== consented.label) throw new Error("The AI provider changed. Check the provider in Apps and try again.");
  if (!current.allowed) await putSharing(consented.id, true);
}

export const stopSharing = (recipient: string) => putSharing(recipient, false);

export function otherAccounts(service: GoogleService): GoogleAccount[] {
  const connected = new Set(service.accounts.map(({ id }) => id));
  const accounts = shown.get().overview?.services.flatMap((each) => each.accounts) ?? [];
  return [...new Map(accounts.filter(({ id }) => !connected.has(id)).map((account) => [account.id, account])).values()];
}

export async function renameGoogleAccount(account: string, nickname: string): Promise<void> {
  const overview = await google.rename(account, nickname);
  await show(Promise.resolve(overview));
}

export function signIn(service: GoogleServiceId, account?: string, shareWith?: string) {
  const { overview } = shown.get();
  if (!overview || starting || overview.login?.state === "pending") return;
  routineSuggestions?.invalidate();
  const attempt = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const login: GoogleLogin = { service, attempt, account: account ?? null, state: "pending", url: null, error: null };
  shown.set({ overview: { ...overview, login } });
  const request = google.startLogin(service, attempt, account, shareWith).catch((error: unknown) => {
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
