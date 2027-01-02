import type { Box, BoxHost, NewHost, Placement, ReviewedTarget, Target } from "../../core/boxes/types";
import type { BoxesClient } from "./client";
import { same } from "./placement";
import { hasFailed } from "./words";

const SETUP_MS = 1600;
const SAMPLE_CERTIFICATE = Array.from({ length: 32 }, (_, index) => ((index * 37 + 91) % 256).toString(16).toUpperCase().padStart(2, "0")).join(":");

/**
 * Simulated like the rest of the browser build: no computer is reached and no box runs.
 * An address with "offline" in it does not answer, one with "self-signed" in it has an unknown certificate, and an image with "missing" in it makes setup fail.
 */
export function sampleClient({ setupMs = SETUP_MS } = {}): BoxesClient {
  const hosts = new Map<string, Omit<BoxHost, "boxes">>();
  /* A host keeps its computers when it is detached, so they are kept by its address. */
  const inventory = new Map<string, readonly Box[]>();
  let generation = 0;
  let placement: Placement = { defaultBox: null, assignments: [], privateBoxes: [] };

  const hostNamed = (name: string) => {
    const host = hosts.get(name);
    if (!host) throw new Error(`there is no host named ${name}`);
    return host;
  };
  const boxesOn = (host: string) => inventory.get(hostNamed(host).address) ?? [];
  const boxNamed = (host: string, name: string) => {
    const box = boxesOn(host).find((each) => each.name === name);
    if (!box) throw new Error(`there is no computer named ${name}`);
    return box;
  };
  const saveAt = (address: string, box: Box) =>
    void inventory.set(address, [...(inventory.get(address) ?? []).filter(({ name }) => name !== box.name), box].sort((a, b) => a.name.localeCompare(b.name)));
  const save = (host: string, box: Box) => saveAt(hostNamed(host).address, box);
  const boot = (host: string, box: Box, detail: string) => {
    const { detail: _, ...plain } = box;
    const starting: Box = { ...plain, state: "starting", detail };
    const { address, settings } = hostNamed(host);
    saveAt(address, starting);
    const fails = settings?.image?.includes("missing");
    setTimeout(() => {
      if (!inventory.get(address)?.includes(starting)) return;
      saveAt(address, fails ? { ...plain, state: "unhealthy", detail: "The image is not on this host. Delete this computer, correct the image path and try again." } : { ...plain, state: "running" });
    }, setupMs);
  };
  const checked = (reviewed: ReviewedTarget | null) => {
    if (!reviewed) return null;
    const { host, box, instanceId } = reviewed;
    if (boxNamed(host, box).instanceId !== instanceId) throw new Error("This computer changed. Review the assignment again.");
    return { host, box };
  };
  const ownerOf = (target: Target) => placement.privateBoxes.find((entry) => same(entry.target, target))?.bot;
  const refuseInUse = (isAffected: (target: Target) => boolean) => {
    if (placement.defaultBox && isAffected(placement.defaultBox)) throw new Error("choose another default computer first");
    if (placement.assignments.some(({ target }) => isAffected(target))) throw new Error("move its bots to another computer first");
  };
  const setAssignment = (bot: string, target: Target | null) => {
    const others = placement.assignments.filter((entry) => entry.bot !== bot);
    placement = { ...placement, assignments: target ? [...others, { bot, target }] : others };
  };
  const reach = ({ name, address }: NewHost) => {
    if (hosts.has(name)) throw new Error(`there is already a host named ${name}`);
    if (address.includes("offline")) throw new Error("No answer from this address. Check that the host is on and reachable.");
  };

  return {
    overview: async () => [...hosts.values()].map((host) => ({ ...host, boxes: boxesOn(host.name) })),
    discovery: async () => [
      { platform: "docker", address: "unix:///var/run/docker.sock", available: true, detail: "Docker 29.0.0" },
      { platform: "vb", address: "local", available: true, detail: "VirtualBox 7.2" },
    ],
    network: async () => null,
    placement: async () => placement,
    async setDefault(reviewed) {
      const target = checked(reviewed);
      if (target && ownerOf(target)) throw new Error("a private computer cannot be the default");
      placement = { ...placement, defaultBox: target };
    },
    async assign(bot, reviewed) {
      const target = checked(reviewed);
      const owner = target && ownerOf(target);
      if (owner && owner !== bot) throw new Error("this computer is private to another bot");
      setAssignment(bot, target);
    },
    async screen(bot) {
      const target = placement.assignments.find((entry) => entry.bot === bot)?.target ?? placement.defaultBox;
      if (!target) throw new Error("this bot has no computer");
      if (boxNamed(target.host, target.box).state !== "running") throw new Error("this computer is not running");
      return { desktopUrl: "about:blank", phone: null };
    },
    async check(host) {
      reach(host);
      return host.address.includes("self-signed") && !host.settings?.certificate ? SAMPLE_CERTIFICATE : null;
    },
    async attach({ token: _, ...host }) {
      reach(host);
      const engine = host.platform && host.platform !== "docker" ? "Ready to create virtual machines." : "29.0.0";
      hosts.set(host.name, { ...host, status: { state: "ready", engine, hasImage: true, phoneReady: host.address.startsWith("ssh:") } });
    },
    async detach(host) {
      refuseInUse((target) => target.host === host);
      hosts.delete(host);
    },
    async provision(host, name, bot, isPrivate) {
      if (boxesOn(host).some((box) => box.name === name)) throw new Error(`there is already a computer named ${name}`);
      const target = { host, box: name };
      boot(host, { name, instanceId: String(++generation), state: "starting", ...(isPrivate && bot && { privateBot: bot }) }, "Starting the desktop.");
      if (bot) setAssignment(bot, target);
      if (bot && isPrivate) placement = { ...placement, privateBoxes: [...placement.privateBoxes, { bot, target }] };
    },
    start: async (host, name) => boot(host, boxNamed(host, name), "Starting the desktop."),
    stop: async (host, name) => save(host, { ...boxNamed(host, name), state: "stopped" }),
    async destroy(host, name, instanceId) {
      if (boxNamed(host, name).instanceId !== instanceId) throw new Error("This computer changed. Check it before deleting it.");
      const gone = { host, box: name };
      if (!hasFailed(boxNamed(host, name))) refuseInUse((target) => same(target, gone));
      inventory.set(hostNamed(host).address, boxesOn(host).filter((box) => box.name !== name));
      placement = {
        defaultBox: same(placement.defaultBox, gone) ? null : placement.defaultBox,
        assignments: placement.assignments.filter(({ target }) => !same(target, gone)),
        privateBoxes: placement.privateBoxes.filter(({ target }) => !same(target, gone)),
      };
    },
    async connect(host, name) {
      boxNamed(host, name);
      const { status } = hostNamed(host);
      const isReachable = status.state === "ready" && status.phoneReady;
      return { desktopUrl: "about:blank", phone: isReachable ? { address: "http://100.101.102.103:7720", token: "sample-token" } : null };
    },
  };
}
