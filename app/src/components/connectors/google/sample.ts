import type { GoogleAccount, GoogleOverview, GoogleRecipient, GoogleService, GoogleServiceId, GoogleSharing } from "../../../core/google/types";
import type { GoogleClient } from "./client";

const SIGN_IN_MS = 2500;

function nextAccount(services: readonly GoogleService[]): GoogleAccount {
  let number = 1;
  while (services.length > 0 && services.every(({ accounts }) => accounts.some(({ id }) => id === String(1000 + number)))) number++;
  const name = ["ana", "bo", "cam"][number - 1] ?? `user${number}`;
  return { id: String(1000 + number), email: `${name}@example.com`, problem: null };
}

const services: readonly GoogleService[] = [
  { id: "gmail", label: "Gmail", description: "Search and read mail, write drafts and send", accounts: [] },
  { id: "calendar", label: "Google Calendar", description: "Read calendars, and add, change or delete events", accounts: [] },
  { id: "sheets", label: "Google Sheets", description: "Find, read, create and edit spreadsheets", accounts: [] },
  { id: "docs", label: "Google Docs", description: "Find, read, create and add to documents", accounts: [] },
  { id: "sites", label: "Google Sites", description: "List sites and see who changed them", accounts: [] },
  { id: "drive", label: "Google Drive", description: "Find files and view their metadata", accounts: [] },
  { id: "tasks", label: "Google Tasks", description: "View task lists, add tasks and mark them complete", accounts: [] },
  { id: "slides", label: "Google Slides", description: "Find, read and create presentations, and add text slides", accounts: [] },
  { id: "contacts", label: "Google Contacts", description: "List and search contacts by name, email or phone number", accounts: [] },
];

const recipients: readonly GoogleRecipient[] = [
  { id: "claude", label: "Claude (Anthropic)", allowed: false },
  { id: "codex", label: "Codex (OpenAI)", allowed: false },
];

/** Simulated like the rest of the browser build: nobody signs in, and each new account is the next fictional person. */
export function sampleGoogle({ signInMs = SIGN_IN_MS, allowed = [] as readonly string[] } = {}): GoogleClient {
  let state: GoogleOverview = { configured: true, services, login: null };
  let sharing: GoogleSharing = { recipients: recipients.map((each) => ({ ...each, allowed: allowed.includes(each.id) })), defaultId: "claude" };
  const setAccounts = (service: GoogleServiceId, change: (accounts: readonly GoogleAccount[]) => readonly GoogleAccount[]) => {
    state = { ...state, services: state.services.map((each) => (each.id === service ? { ...each, accounts: change(each.accounts) } : each)) };
  };
  return {
    overview: async () => state,
    sharing: async () => sharing,
    async setSharing(recipient, allowed) {
      if (!sharing.recipients.some(({ id }) => id === recipient)) throw new Error("That AI provider is not set up here.");
      sharing = { ...sharing, recipients: sharing.recipients.map((each) => (each.id === recipient ? { ...each, allowed } : each)) };
      return sharing;
    },
    async startLogin(service, attempt, account) {
      if (state.login?.state === "pending") throw new Error("Finish or cancel the current Google sign-in first.");
      const login = { service, attempt, account: account ?? null, state: "pending", url: null, error: null } as const;
      state = { ...state, login };
      setTimeout(() => {
        if (state.login !== login) return;
        const known = state.services.flatMap(({ accounts }) => accounts).find(({ id }) => id === account);
        if (known) {
          const working = { ...known, problem: null };
          setAccounts(service, (accounts) => accounts.some(({ id }) => id === account) ? accounts.map((each) => each.id === account ? working : each) : [...accounts, working]);
        } else {
          const next = nextAccount(state.services.filter(({ id }) => service === id));
          setAccounts(service, (accounts) => accounts.some(({ id }) => id === next.id) ? accounts : [...accounts, next]);
        }
        state = { ...state, login: null };
      }, signInMs);
      return state;
    },
    async cancelLogin(attempt) {
      if (state.login?.attempt === attempt) state = { ...state, login: null };
      return state;
    },
    async setDefault(service, account) {
      setAccounts(service, (accounts) => accounts.toSorted((a, b) => Number(b.id === account) - Number(a.id === account)));
      return state;
    },
    async remove(service, account) {
      setAccounts(service, (accounts) => accounts.filter(({ id }) => id !== account));
    },
  };
}
