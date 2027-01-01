import type { BoxConnection, BoxHost, BoxNetwork, Detection, Placement } from "../../core/boxes/types";
import { agentdCall } from "../../native/agentd-call";
import type { BoxesClient } from "./client";

export function agentdClient(send?: typeof fetch): BoxesClient {
  const call = agentdCall("/v1/boxes", send);
  const hostAt = (host: string) => `/hosts/${encodeURIComponent(host)}`;
  const boxAt = (host: string, box: string) => `${hostAt(host)}/boxes/${encodeURIComponent(box)}`;
  const botAt = (bot: string) => `/placement/bots/${encodeURIComponent(bot)}`;
  return {
    overview: async () => (await call<{ hosts: BoxHost[] }>("GET", "")).hosts,
    discovery: async () => (await call<{ detected: Detection[] }>("GET", "/discovery")).detected,
    network: async () => (await call<{ network: BoxNetwork | null }>("GET", "/network")).network,
    placement: async () => (await call<{ placement: Placement }>("GET", "/placement")).placement,
    setDefault: (target) => call("PUT", "/placement/default", { target }),
    assign: (bot, target) => call("PUT", botAt(bot), { target }),
    screen: async (bot) => (await call<{ connection: BoxConnection }>("POST", `${botAt(bot)}/screen`, {})).connection,
    check: async (host) => (await call<{ certificate?: string | null }>("POST", "/hosts/check", host)).certificate ?? null,
    attach: (host) => call("POST", "/hosts", host),
    detach: (host) => call("DELETE", hostAt(host)),
    provision: (host, name, bot, isPrivate) => call("POST", `${hostAt(host)}/provision`, { name, bot, isPrivate }),
    start: (host, box) => call("POST", `${boxAt(host, box)}/start`, {}),
    stop: (host, box) => call("POST", `${boxAt(host, box)}/stop`, {}),
    destroy: (host, box, instanceId) => call("DELETE", `${boxAt(host, box)}/instances/${encodeURIComponent(instanceId)}`),
    connect: async (host, box) => (await call<{ connection: BoxConnection }>("POST", `${boxAt(host, box)}/connect`, {})).connection,
  };
}
