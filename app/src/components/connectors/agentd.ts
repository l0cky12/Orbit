import type { CliLogin, Connector, Overview } from "../../core/connectors/types";
import type { ConnectorsClient } from "./client";

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdClient(send: typeof fetch = (...request) => fetch(...request)): ConnectorsClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(`/v1/connectors${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  const change = async (method: string, path: string, body?: unknown) => (await call<{ connector: Connector }>(method, path, body)).connector;
  const at = (name: string) => `/${encodeURIComponent(name)}`;
  const accountAt = (name: string, account: string) => `${at(name)}/accounts/${encodeURIComponent(account)}`;
  return {
    overview: () => call<Overview>("GET", ""),
    add: (connector) => change("POST", "", connector),
    update: (name, patch) => change("PATCH", at(name), patch),
    cliLogin: async (program) => (await call<{ login: CliLogin }>("GET", `/cli/${program}`)).login,
    reconnect: (name) => change("POST", `${at(name)}/reconnect`, {}),
    remove: async (name) => void (await call("DELETE", at(name))),
    startLogin: (name, attempt, account) => change("POST", `${account === undefined ? at(name) : accountAt(name, account)}/login`, { attempt }),
    finishLogin: (name, callbackUrl) => change("POST", `${at(name)}/login/code`, { callbackUrl }),
    cancelLogin: (name, attempt) => change("POST", `${at(name)}/login/cancel`, { attempt }),
    removeAccount: (name, account) => change("DELETE", accountAt(name, account)),
    check: (name) => change("POST", `${at(name)}/check`, {}),
  };
}
