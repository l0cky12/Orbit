import type { Connector, ConnectorsClient, Overview } from "./client";

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdClient(send: typeof fetch = (...request) => fetch(...request)): ConnectorsClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(`/v1/connectors${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error);
    return answer;
  }
  const change = async (method: string, path: string, body?: unknown) => (await call<{ connector: Connector }>(method, path, body)).connector;
  const at = (name: string) => `/${encodeURIComponent(name)}`;
  return {
    overview: () => call<Overview>("GET", ""),
    add: (connector) => change("POST", "", connector),
    update: (name, patch) => change("PATCH", at(name), patch),
    remove: async (name) => void (await call("DELETE", at(name))),
    startLogin: (name) => change("POST", `${at(name)}/login`, {}),
    finishLogin: (name, callbackUrl) => change("POST", `${at(name)}/login/code`, { callbackUrl }),
    cancelLogin: (name) => change("POST", `${at(name)}/login/cancel`, {}),
  };
}
