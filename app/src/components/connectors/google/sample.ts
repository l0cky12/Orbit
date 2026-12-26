import type { GoogleAccount, GoogleOverview, GoogleService, GoogleServiceId } from "../../../core/google/types";
import type { GoogleClient } from "./client";

const SIGN_IN_MS = 2500;
const people: readonly GoogleAccount[] = [
  { id: "1001", email: "ana@example.com", problem: null },
  { id: "1002", email: "bo@example.com", problem: null },
];

const services: readonly GoogleService[] = [
  { id: "gmail", label: "Gmail", description: "Search and read mail, write drafts and send", accounts: [] },
  { id: "calendar", label: "Google Calendar", description: "Read calendars, and add, change or delete events", accounts: [] },
  { id: "sheets", label: "Google Sheets", description: "Find, read, create and edit spreadsheets", accounts: [] },
  { id: "docs", label: "Google Docs", description: "Find, read, create and add to documents", accounts: [] },
  { id: "sites", label: "Google Sites", description: "List your sites and see who changed them. Google has no way to edit them from here.", accounts: [] },
];

/** Simulated like the rest of the browser build: nobody signs in, and each new account is the next fictional person. */
export function sampleGoogle({ signInMs = SIGN_IN_MS } = {}): GoogleClient {
  let state: GoogleOverview = { configured: true, services, login: null };
  const setAccounts = (service: GoogleServiceId, change: (accounts: readonly GoogleAccount[]) => readonly GoogleAccount[]) => {
    state = { ...state, services: state.services.map((each) => (each.id === service ? { ...each, accounts: change(each.accounts) } : each)) };
  };
  return {
    overview: async () => state,
    async startLogin(service, attempt, account) {
      if (state.login?.state === "pending") throw new Error("Finish or cancel the current Google sign-in first.");
      const login = { service, attempt, account: account ?? null, state: "pending", url: null, error: null } as const;
      state = { ...state, login };
      setTimeout(() => {
        if (state.login !== login) return;
        setAccounts(service, (accounts) => {
          const next = people.find(({ id }) => !accounts.some((each) => each.id === id));
          return next && account === undefined ? [...accounts, next] : accounts;
        });
        state = { ...state, login: null };
      }, signInMs);
      return state;
    },
    async cancelLogin(attempt) {
      if (state.login?.attempt === attempt) state = { ...state, login: null };
      return state;
    },
    async setGmailDefault(account) {
      setAccounts("gmail", (accounts) => accounts.toSorted((a, b) => Number(b.id === account) - Number(a.id === account)));
      return state;
    },
    async remove(service, account) {
      setAccounts(service, (accounts) => accounts.filter(({ id }) => id !== account));
    },
  };
}
