import type { GoogleOverview, GoogleServiceId, GoogleSharing } from "../../../core/google/types";
import { agentdCall } from "../../../native/agentd-call";
import { selectClient, shell } from "../../../native/bridge";
import { sampleGoogle } from "./sample";

export interface GoogleClient {
  overview(): Promise<GoogleOverview>;
  /** Which AI providers may receive Google data. Separate from the sign-ins. */
  sharing(): Promise<GoogleSharing>;
  setSharing(recipient: string, allowed: boolean): Promise<GoogleSharing>;
  /** Also opens the sign-in page in the browser of the user. */
  startLogin(service: GoogleServiceId, attempt: string, account?: string, shareWith?: string): Promise<GoogleOverview>;
  cancelLogin(attempt?: string): Promise<GoogleOverview>;
  rename(account: string, nickname: string): Promise<GoogleOverview>;
  setDefault(service: GoogleServiceId, account: string): Promise<GoogleOverview>;
  uninstall(service: GoogleServiceId): Promise<GoogleOverview>;
  remove(service: GoogleServiceId, account: string): Promise<void>;
}

const desktopGoogle: GoogleClient = {
  overview: shell.googleOverview,
  sharing: shell.googleSharing,
  setSharing: shell.setGoogleSharing,
  startLogin: shell.startGoogleLogin,
  cancelLogin: shell.cancelGoogleLogin,
  rename: shell.renameGoogleAccount,
  setDefault: shell.setGoogleDefault,
  uninstall: shell.uninstallGoogleApp,
  remove: shell.removeGoogleAccount,
};

function openPage(url: string) {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Could not open your browser. Select Open the page to try again, or cancel sign-in.");
  tab.opener = null;
  tab.location.replace(url);
}

export function agentdGoogle(send?: typeof fetch, open = openPage): GoogleClient {
  const call = agentdCall("/v1/google", send);
  return {
    overview: () => call("GET", ""),
    sharing: () => call("GET", "/sharing"),
    setSharing: (recipient, allowed) => call("PUT", "/sharing", { recipient, allowed }),
    async startLogin(service, attempt, account, shareWith) {
      const started = await call<GoogleOverview>("POST", "/login", { service, attempt, account, shareWith });
      if (started.login?.url) open(started.login.url);
      return started;
    },
    cancelLogin: (attempt) => call("POST", "/login/cancel", { attempt }),
    rename: (account, nickname) => call("PUT", `/accounts/${encodeURIComponent(account)}/nickname`, { nickname }),
    setDefault: (service, account) => call("PUT", `/${encodeURIComponent(service)}/default`, { account }),
    uninstall: (service) => call("DELETE", `/${encodeURIComponent(service)}`),
    remove: async (service, account) => void (await call("DELETE", `/${encodeURIComponent(service)}/accounts/${encodeURIComponent(account)}`)),
  };
}

export const google = selectClient<GoogleClient>(desktopGoogle, sampleGoogle, agentdGoogle);
