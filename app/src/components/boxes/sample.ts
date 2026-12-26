import type { Box, BoxHost } from "../../core/boxes/types";
import type { BoxesClient } from "./client";

const START_MS = 1200;

/** Simulated like the rest of the browser build: no computer is reached and no box runs. */
export function sampleClient({ startMs = START_MS } = {}): BoxesClient {
  const hosts = new Map<string, BoxHost>();

  const hostNamed = (name: string) => {
    const host = hosts.get(name);
    if (!host) throw new Error(`there is no host named ${name}`);
    return host;
  };
  const setBoxes = (host: string, change: (boxes: readonly Box[]) => readonly Box[]) => {
    const old = hostNamed(host);
    hosts.set(host, { ...old, boxes: change(old.boxes) });
  };
  const boxNamed = (host: string, name: string) => {
    const box = hostNamed(host).boxes.find((each) => each.name === name);
    if (!box) throw new Error(`there is no box named ${name}`);
    return box;
  };
  const save = (host: string, box: Box) => {
    setBoxes(host, (boxes) => [...boxes.filter(({ name }) => name !== box.name), box].sort((a, b) => a.name.localeCompare(b.name)));
  };
  const boot = (host: string, name: string) => {
    const starting: Box = { name, state: "starting" };
    save(host, starting);
    setTimeout(() => hosts.get(host)?.boxes.includes(starting) && save(host, { name, state: "running" }), startMs);
  };

  return {
    overview: async () => [...hosts.values()],
    async attach(host) {
      if (hosts.has(host.name)) throw new Error(`there is already a host named ${host.name}`);
      hosts.set(host.name, { ...host, status: { state: "ready", engine: "29.0.0", hasImage: true, phoneReady: host.address.startsWith("ssh:") }, boxes: [] });
    },
    detach: async (host) => void hosts.delete(host),
    async create(host, name) {
      if (hostNamed(host).boxes.some((box) => box.name === name)) throw new Error(`there is already a box named ${name}`);
      boot(host, name);
    },
    start: async (host, name) => boot(host, boxNamed(host, name).name),
    stop: async (host, name) => save(host, { ...boxNamed(host, name), state: "stopped" }),
    destroy: async (host, name) => setBoxes(host, (boxes) => boxes.filter((box) => box.name !== name)),
    async connect(host, name) {
      boxNamed(host, name);
      const { status } = hostNamed(host);
      const isReachable = status.state === "ready" && status.phoneReady;
      return { desktopUrl: "about:blank", phone: isReachable ? { address: "http://100.101.102.103:7720", token: "sample-token" } : null };
    },
  };
}
