import type { GoogleLoginTarget, GoogleOverview, GoogleServiceId, GoogleSharing } from "../../../core/google/types";
import { agentdCall } from "../../../native/agentd-call";
import { selectClient, shell } from "../../../native/bridge";
import { sampleGoogle } from "./sample";

export interface GoogleClient {
  overview(): Promise<GoogleOverview>;
  /** Which AI providers may receive Google data. Separate from the sign-ins. */
  sharing(): Promise<GoogleSharing>;
  setSharing(recipient: string, allowed: boolean): Promise<GoogleSharing>;
  /** Also opens the sign-in page in the browser of the user. */
  startLogin(service: GoogleLoginTarget, attempt: string, account?: string): Promise<GoogleOverview>;
  cancelLogin(attempt?: string): Promise<GoogleOverview>;
  setDefault(service: GoogleServiceId, account: string): Promise<GoogleOverview>;
  remove(service: GoogleServiceId, account: string): Promise<void>;
}

const desktopGoogle: GoogleClient = {
  overview: shell.googleOverview,
  sharing: shell.googleSharing,
  setSharing: shell.setGoogleSharing,
  startLogin: shell.startGoogleLogin,
  cancelLogin: shell.cancelGoogleLogin,
  setDefault: shell.setGoogleDefault,
  remove: shell.removeGoogleAccount,
};

const openPage = (url: string) => void window.open(url, "_blank", "noopener");

export function agentdGoogle(send?: typeof fetch, open = openPage): GoogleClient {
  const call = agentdCall("/v1/google", send);
  return {
    overview: () => call("GET", ""),
    sharing: () => call("GET", "/sharing"),
    setSharing: (recipient, allowed) => call("PUT", "/sharing", { recipient, allowed }),
    async startLogin(service, attempt, account) {
      const started = await call<GoogleOverview>("POST", "/login", { service, attempt, account });
      if (started.login?.url) open(started.login.url);
      return started;
    },
    cancelLogin: (attempt) => call("POST", "/login/cancel", { attempt }),
    setDefault: (service, account) => call("PUT", `/${encodeURIComponent(service)}/default`, { account }),
    remove: async (service, account) => void (await call("DELETE", `/${encodeURIComponent(service)}/accounts/${encodeURIComponent(account)}`)),
  };
}

export const google = selectClient<GoogleClient>(desktopGoogle, sampleGoogle, agentdGoogle);
