import type { CliLogin, Connector, Overview } from "../../core/connectors/types";
import { agentdCall } from "../../native/agentd-call";
import type { ConnectorsClient } from "./client";

export function agentdClient(send?: typeof fetch): ConnectorsClient {
  const call = agentdCall("/v1/connectors", send);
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
    async startLogin(name, attempt, account) {
      const started = await change("POST", `${account === undefined ? at(name) : accountAt(name, account)}/login`, { attempt });
      const { login } = started;
      const { server, preset } = started;
      const browser = preset === "github" ? login?.phase === "authorize"
        : preset && server.type === "http" && server.auth.type === "oauth" && !server.auth.hasClient;
      if (browser && login?.state === "pending" && login.url?.startsWith("https://"))
        window.open(login.url, "_blank", "noopener,noreferrer");
      return started;
    },
    finishLogin: (name, callbackUrl) => change("POST", `${at(name)}/login/code`, { callbackUrl }),
    cancelLogin: (name, attempt) => change("POST", `${at(name)}/login/cancel`, { attempt }),
    removeAccount: (name, account) => change("DELETE", accountAt(name, account)),
    check: (name) => change("POST", `${at(name)}/check`, {}),
  };
}
