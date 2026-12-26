import { useGoogle } from "../../connectors/google/state";
import type { EventDraft } from "./event-draft";

/** The accounts that Gmail has, as the Google section of Settings lists them. */
export function useGmailAccounts() {
  const { overview } = useGoogle();
  return overview?.services.find(({ id }) => id === "gmail")?.accounts ?? [];
}

/** A Gmail trigger starts with the first account, so the form never shows an account that saving would not use. */
export function withAccount(draft: EventDraft, accounts: readonly { readonly id: string }[]): EventDraft {
  const [first] = accounts;
  return draft.source === "gmail" && draft.account === "" && first ? { ...draft, account: first.id } : draft;
}
