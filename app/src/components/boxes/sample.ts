import type { Box, BoxHost } from "../../core/boxes/types";
import type { BoxesClient } from "./client";

const START_MS = 1200;

/** Simulated like the rest of the browser build: no computer is reached and no box runs. */
export function sampleClient({ startMs = START_MS } = {}): BoxesClient {
  const hosts = new Map<string, Omit<BoxHost, "boxes">>();
  const inventory = new Map<string, readonly Box[]>();
  const boxesAt = (address: string) => inventory.get(address) ?? [];

  const hostNamed = (name: string) => {
    const host = hosts.get(name);
    if (!host) throw new Error(`there is no host named ${name}`);
    return host;
  };
  const setBoxes = (address: string, change: (boxes: readonly Box[]) => readonly Box[]) => {
    inventory.set(address, change(boxesAt(address)));
  };
  const boxNamed = (host: string, name: string) => {
    const box = boxesAt(hostNamed(host).address).find((each) => each.name === name);
    if (!box) throw new Error(`there is no box named ${name}`);
    return box;
  };
  const save = (address: string, box: Box) => {
    setBoxes(address, (boxes) => [...boxes.filter(({ name }) => name !== box.name), box].sort((a, b) => a.name.localeCompare(b.name)));
  };
  const boot = (host: string, name: string) => {
    const starting: Box = { name, state: "starting" };
    const { address } = hostNamed(host);
    save(address, starting);
    setTimeout(() => boxesAt(address).includes(starting) && save(address, { name, state: "running" }), startMs);
  };

  return {
    overview: async () => [...hosts.values()].map((host) => ({ ...host, boxes: boxesAt(host.address) })),
    async attach(host) {
      if (hosts.has(host.name)) throw new Error(`there is already a host named ${host.name}`);
      hosts.set(host.name, { ...host, status: { state: "ready", engine: "29.0.0", hasImage: true, phoneReady: host.address.startsWith("ssh:") } });
    },
    detach: async (host) => void hosts.delete(host),
    async create(host, name) {
      if (boxesAt(hostNamed(host).address).some((box) => box.name === name)) throw new Error(`there is already a box named ${name}`);
      boot(host, name);
    },
    start: async (host, name) => boot(host, boxNamed(host, name).name),
    stop: async (host, name) => save(hostNamed(host).address, { ...boxNamed(host, name), state: "stopped" }),
    destroy: async (host, name) => setBoxes(hostNamed(host).address, (boxes) => boxes.filter((box) => box.name !== name)),
    async connect(host, name) {
      boxNamed(host, name);
      const { status } = hostNamed(host);
      const isReachable = status.state === "ready" && status.phoneReady;
      return { desktopUrl: "about:blank", phone: isReachable ? { address: "http://100.101.102.103:7720", token: "sample-token" } : null };
    },
  };
}
