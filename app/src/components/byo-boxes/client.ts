import type { ByoBoxesClient, Cloud, CloudBoxConnection } from "../../core/byo-boxes";
import { agentdCall } from "../../native/agentd-call";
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

export function agentdClient(send?: typeof fetch): ByoBoxesClient {
  const call = agentdCall("/v1/byo-boxes", send);
  const change = async (method: string, path: string, body?: unknown) => void (await call(method, path, body));
  const box = (cloud: string, name: string) => `/${cloud}/boxes/${encodeURIComponent(name)}`;
  return {
    overview: async () => (await call<{ clouds: Cloud[] }>("GET", "")).clouds,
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
