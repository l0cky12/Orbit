import type { BoxHost, Placement, Platform, Target } from "../../core/boxes/types";
import type { Bot } from "../../core/types";

export const platforms = {
  pve: "Proxmox VE",
  nas: "TrueNAS",
  hv: "Hyper-V",
  vs: "VMware vSphere",
  vb: "VirtualBox",
  docker: "Docker",
} satisfies Record<Platform, string>;

export const platformOf = (host: BoxHost) => host.platform ?? "docker";
export const isLocal = (host: BoxHost) => host.address === "local" || host.address.startsWith("unix:");
export const runsAs = (host: BoxHost) => platformOf(host) === "docker" ? "Docker container" : `${platforms[platformOf(host)]} VM`;
export const labelOf = (target: Target | null) => target ? `${target.box} · ${target.host}` : "Local workspace";
export const same = (a: Target | null, b: Target | null) => a?.host === b?.host && a?.box === b?.box;

export function directory(hosts: readonly BoxHost[], placement: Placement, roster: readonly Bot[]) {
  const bots = roster.filter((bot) => !bot.hidden && !bot.shared);
  const assigned = (id: string) => placement.assignments.find(({ bot }) => bot === id)?.target ?? null;
  const current = (id: string) => assigned(id) ?? placement.defaultBox;
  const owner = (target: Target) => placement.privateBoxes.find((entry) => same(entry.target, target))?.bot;
  const reserved = (id: string) => placement.privateBoxes.find(({ bot }) => bot === id)?.target;
  const members = (target: Target) => bots.filter(({ id }) => same(current(id), target));
  const shared = hosts.flatMap((host) => host.boxes.map((box) => ({ host: host.name, box: box.name }))).filter((target) => !owner(target));
  return { hosts, bots, assigned, current, owner, reserved, members, shared, defaultBox: placement.defaultBox };
}

export type Directory = ReturnType<typeof directory>;
