import type { BoxConnection, BoxHost } from "../../core/boxes/types";
import { agentdCall } from "../../native/agentd-call";
import type { BoxesClient } from "./client";

export function agentdClient(send?: typeof fetch): BoxesClient {
  const call = agentdCall("/v1/boxes", send);
  const hostAt = (host: string) => `/hosts/${encodeURIComponent(host)}`;
  const boxAt = (host: string, box: string) => `${hostAt(host)}/boxes/${encodeURIComponent(box)}`;
  return {
    overview: async () => (await call<{ hosts: BoxHost[] }>("GET", "")).hosts,
    attach: (host) => call("POST", "/hosts", host),
    detach: (host) => call("DELETE", hostAt(host)),
    create: (host, name) => call("POST", `${hostAt(host)}/boxes`, { name }),
    start: (host, box) => call("POST", `${boxAt(host, box)}/start`, {}),
    stop: (host, box) => call("POST", `${boxAt(host, box)}/stop`, {}),
    destroy: (host, box) => call("DELETE", boxAt(host, box)),
    connect: async (host, box) => (await call<{ connection: BoxConnection }>("POST", `${boxAt(host, box)}/connect`, {})).connection,
  };
}
