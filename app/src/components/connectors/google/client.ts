import type { GoogleOverview, GoogleServiceId } from "../../../core/google/types";
import { agentdCall } from "../../../native/agentd-call";
import { selectClient, shell } from "../../../native/bridge";
import { throughHome } from "../../../native/home-apps";
import { sampleGoogle } from "./sample";

export interface GoogleClient {
  overview(): Promise<GoogleOverview>;
  /** Also opens the sign-in page in the browser of the user. */
  startLogin(service: GoogleServiceId, attempt: string, account?: string): Promise<GoogleOverview>;
  /** Takes the address of a last page that did not load. Google may then ask again, on a page that this opens too. */
  finishLogin(callbackUrl: string): Promise<GoogleOverview>;
  cancelLogin(attempt?: string): Promise<GoogleOverview>;
  rename(account: string, nickname: string): Promise<GoogleOverview>;
  setDefault(service: GoogleServiceId, account: string): Promise<GoogleOverview>;
  uninstall(service: GoogleServiceId): Promise<GoogleOverview>;
  remove(service: GoogleServiceId, account: string): Promise<void>;
}

const desktopGoogle: GoogleClient = {
  overview: shell.googleOverview,
  startLogin: shell.startGoogleLogin,
  finishLogin: shell.finishGoogleLogin,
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
  const signIn = async (path: string, body: unknown) => {
    const overview = await call<GoogleOverview>("POST", path, body);
    if (overview.login?.url) open(overview.login.url);
    return overview;
  };
  return {
    overview: () => call("GET", ""),
    startLogin: (service, attempt, account) => signIn("/login", { service, attempt, account }),
    finishLogin: (callbackUrl) => signIn("/login/code", { callbackUrl }),
    cancelLogin: (attempt) => call("POST", "/login/cancel", { attempt }),
    rename: (account, nickname) => call("PUT", `/accounts/${encodeURIComponent(account)}/nickname`, { nickname }),
    setDefault: (service, account) => call("PUT", `/${encodeURIComponent(service)}/default`, { account }),
    uninstall: (service) => call("DELETE", `/${encodeURIComponent(service)}`),
    remove: async (service, account) => void (await call("DELETE", `/${encodeURIComponent(service)}/accounts/${encodeURIComponent(account)}`)),
  };
}

export const google = throughHome(selectClient<GoogleClient>(desktopGoogle, sampleGoogle, agentdGoogle));
