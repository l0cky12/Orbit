import type { ByoBoxesClient, Cloud, CloudBoxConnection } from "../../core/byo-boxes";
import { isNative, shell } from "../../native/bridge";
import { sampleClient } from "./sample";

const desktopClient: ByoBoxesClient = {
  overview: shell.byoClouds,
  saveToken: shell.saveCloudToken,
  deleteToken: shell.deleteCloudToken,
  create: shell.createCloudBox,
  start: shell.startCloudBox,
  stop: shell.stopCloudBox,
  destroy: shell.destroyCloudBox,
  connect: shell.connectCloudBox,
};

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdClient(send: typeof fetch = (...request) => fetch(...request)): ByoBoxesClient {
  async function call<T>(method: string, path = "", body?: unknown): Promise<T> {
    const response = await send(`/v1/byo-boxes${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  const change = async (method: string, path: string, body?: unknown) => void (await call(method, path, body));
  const box = (cloud: string, name: string) => `/${cloud}/boxes/${encodeURIComponent(name)}`;
  return {
    overview: async () => (await call<{ clouds: Cloud[] }>("GET")).clouds,
    saveToken: (cloud, value) => change("PUT", `/${cloud}/token`, { value }),
    deleteToken: (cloud) => change("DELETE", `/${cloud}/token`),
    create: (cloud, spec) => change("POST", `/${cloud}/boxes`, spec),
    start: (cloud, name) => change("POST", `${box(cloud, name)}/start`, {}),
    stop: (cloud, name) => change("POST", `${box(cloud, name)}/stop`, {}),
    destroy: (cloud, name) => change("DELETE", box(cloud, name)),
    connect: async (cloud, name) => (await call<{ connection: CloudBoxConnection }>("POST", `${box(cloud, name)}/connect`, {})).connection,
  };
}

export const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

function chooseClient(): ByoBoxesClient {
  if (isNative) return desktopClient;
  return isSimulated ? sampleClient() : agentdClient();
}

export const client = chooseClient();
