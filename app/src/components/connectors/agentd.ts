import type { CliLogin, Connector, Overview } from "../../core/connectors/types";
import type { ConnectorsClient } from "./client";

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdCall(base: string, send: typeof fetch = (...request) => fetch(...request)) {
  return async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(`${base}${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  };
}

export function agentdClient(send?: typeof fetch): ConnectorsClient {
  const call = agentdCall("/v1/connectors", send);
  const change = async (method: string, path: string, body?: unknown) => (await call<{ connector: Connector }>(method, path, body)).connector;
  const at = (name: string) => `/${encodeURIComponent(name)}`;
  return {
    overview: () => call<Overview>("GET", ""),
    add: (connector) => change("POST", "", connector),
    update: (name, patch) => change("PATCH", at(name), patch),
    cliLogin: async (program) => (await call<{ login: CliLogin }>("GET", `/cli/${program}`)).login,
    reconnect: (name) => change("POST", `${at(name)}/reconnect`, {}),
    remove: async (name) => void (await call("DELETE", at(name))),
    startLogin: (name) => change("POST", `${at(name)}/login`, {}),
    finishLogin: (name, callbackUrl) => change("POST", `${at(name)}/login/code`, { callbackUrl }),
    cancelLogin: (name) => change("POST", `${at(name)}/login/cancel`, {}),
    check: (name) => change("POST", `${at(name)}/check`, {}),
  };
}
