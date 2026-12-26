import type { GoogleLoginTarget, GoogleOverview, GoogleServiceId } from "../../../core/google/types";
import { isNative, shell } from "../../../native/bridge";
import { isSimulated } from "../client";
import { sampleGoogle } from "./sample";

export interface GoogleClient {
  overview(): Promise<GoogleOverview>;
  /** Also opens the sign-in page in the browser of the user. */
  startLogin(service: GoogleLoginTarget, attempt: string, account?: string): Promise<GoogleOverview>;
  cancelLogin(attempt?: string): Promise<GoogleOverview>;
  setDefault(service: GoogleServiceId, account: string): Promise<GoogleOverview>;
  remove(service: GoogleServiceId, account: string): Promise<void>;
}

const desktopGoogle: GoogleClient = {
  overview: shell.googleOverview,
  startLogin: shell.startGoogleLogin,
  cancelLogin: shell.cancelGoogleLogin,
  setDefault: shell.setGoogleDefault,
  remove: shell.removeGoogleAccount,
};

const openPage = (url: string) => void window.open(url, "_blank", "noopener");

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdGoogle(send: typeof fetch = (...request) => fetch(...request), open = openPage): GoogleClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(`/v1/google${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  return {
    overview: () => call("GET", ""),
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

function chooseGoogle(): GoogleClient {
  if (isNative) return desktopGoogle;
  return isSimulated ? sampleGoogle() : agentdGoogle();
}

export const google = chooseGoogle();
