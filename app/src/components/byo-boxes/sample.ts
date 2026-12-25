import type { ByoBoxesClient, BoxState, Cloud, CloudBox } from "../../core/byo-boxes";

const CLOUDS: readonly Cloud[] = [
  {
    id: "fly", label: "Fly.io", tokenUrl: "https://fly.io/dashboard/personal/tokens", needsTailscaleKey: false, wakesOnConnect: true,
    tokenHelp: "Create an organization token on Fly.io.",
    stoppedCost: "No compute cost while asleep. The disk costs about $1.80 a month.",
    priceNote: "The box sleeps when nobody is connected, and wakes when you open it.",
    connectHelp: "The box can need a minute to wake up.",
    regions: [{ id: "iad", label: "Ashburn, US" }, { id: "fra", label: "Frankfurt, Germany" }],
    sizes: [{ id: "2x-2gb", label: "2 shared CPUs, 2 GB", price: "$0.019 an hour awake, at most $13.39 a month, plus about $1.80 for the disk" }],
    status: { state: "no_token" },
  },
  {
    id: "hetzner", label: "Hetzner Cloud", tokenUrl: "https://console.hetzner.cloud/projects", needsTailscaleKey: true, wakesOnConnect: false,
    tokenHelp: "Open a project on Hetzner, then Security, API tokens. The token needs read and write access.",
    stoppedCost: "A stopped server costs the same as a running one. Only Destroy ends the cost.",
    priceNote: "The server is always on.",
    connectHelp: "This computer must be in your tailnet.",
    regions: [{ id: "nbg1", label: "Nuremberg, Germany" }],
    sizes: [{ id: "cx23", label: "CX23, 2 CPUs, 4 GB", price: "€5.99 a month" }],
    status: { state: "no_token" },
  },
];

/** Creates nothing and keeps no token. A change ends after `changeMs`. */
export function sampleClient({ changeMs = 1_500 } = {}): ByoBoxesClient {
  const boxes = new Map<string, readonly CloudBox[]>();
  const put = (cloud: string, box: CloudBox) => boxes.set(cloud, [...(boxes.get(cloud) ?? []).filter(({ name }) => name !== box.name), box]);
  const change = (cloud: string, box: CloudBox, during: BoxState, after: BoxState) => {
    put(cloud, { ...box, state: during });
    setTimeout(() => {
      if (boxes.get(cloud)?.some(({ name }) => name === box.name)) put(cloud, { ...box, state: after });
    }, changeMs);
  };
  const find = (cloud: string, name: string) => {
    const box = boxes.get(cloud)?.find((each) => each.name === name);
    if (!box) throw new Error(`there is no box named ${name}`);
    return box;
  };
  return {
    overview: async () => CLOUDS.map((cloud) => ({ ...cloud, status: boxes.has(cloud.id) ? { state: "ready", boxes: boxes.get(cloud.id) ?? [] } : { state: "no_token" } })),
    saveToken: async (cloud) => void boxes.set(cloud, boxes.get(cloud) ?? []),
    deleteToken: async (cloud) => void boxes.delete(cloud),
    create: async (cloud, { name, region, size }) => change(cloud, { name, region, size, state: "starting" }, "starting", "running"),
    start: async (cloud, name) => change(cloud, find(cloud, name), "starting", "running"),
    stop: async (cloud, name) => change(cloud, find(cloud, name), "stopping", "stopped"),
    destroy: async (cloud, name) => void boxes.set(cloud, (boxes.get(cloud) ?? []).filter((box) => box.name !== name)),
    connect: async () => {
      throw new Error("A simulated box has no desktop to open.");
    },
  };
}
