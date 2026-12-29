import type { BoxHost, Placement, Platform, Target } from "../../core/boxes/types";
import type { Bot } from "../../core/types";
import { hasFailed } from "./words";

export const platforms = {
  pve: "Proxmox VE",
  nas: "TrueNAS",
  hv: "Hyper-V",
  vs: "VMware vSphere",
  vb: "VirtualBox",
  docker: "Docker",
} satisfies Record<Platform, string>;

export const DIRECT = "Directly on this PC";

export const platformOf = (host: BoxHost) => host.platform ?? "docker";
export const isLocal = ({ address }: Pick<BoxHost, "address">) => address === "local" || /^(unix|npipe):/.test(address);
export const runsAs = (host: BoxHost) => platformOf(host) === "docker" ? "Docker container" : `${platforms[platformOf(host)]} VM`;
export const same = (a: Target | null | undefined, b: Target | null | undefined) => a?.host === b?.host && a?.box === b?.box;
export const listOf = (bots: readonly Pick<Bot, "name">[]) => new Intl.ListFormat("en").format(bots.map(({ name }) => name));

export function freeName(base: string, taken: readonly string[]): string {
  const names = [base, ...taken.map((_, index) => `${base}-${index + 2}`)];
  return names.find((name) => !taken.includes(name)) ?? base;
}

export function directory(hosts: readonly BoxHost[], placement: Placement, roster: readonly Bot[]) {
  const { defaultBox, assignments, privateBoxes } = placement;
  const bots = roster.filter((bot) => !bot.hidden && !bot.shared);
  const local = hosts.filter(isLocal);
  const places = hosts.flatMap(({ name: host, boxes }) => boxes.map((box) => ({ box, target: { host, box: box.name } })));

  const placeOf = (name: string) => {
    if (!local.some((host) => host.name === name)) return name;
    return local.length > 1 ? `This PC (${name})` : "This PC";
  };
  const labelOf = (target: Target | null) => target ? `${target.box} · ${placeOf(target.host)}` : DIRECT;
  const assigned = (id: string) => assignments.find(({ bot }) => bot === id)?.target ?? null;
  const current = (id: string) => assigned(id) ?? defaultBox;
  const owner = (target: Target) => privateBoxes.find((entry) => same(entry.target, target))?.bot ?? places.find((place) => same(place.target, target))?.box.privateBot;
  const reserved = (id: string) => places.find(({ target }) => owner(target) === id)?.target;
  const members = (target: Target | null) => target ? bots.filter(({ id }) => same(current(id), target)) : [];
  const shared = places.filter(({ box, target }) => !owner(target) && !hasFailed(box)).map(({ target }) => target);
  /** The computers that agentd refuses to delete, because Bots depend on them. */
  const inUse = (target: Target) => same(target, defaultBox) || bots.some(({ id }) => same(assigned(id), target));

  return { hosts, bots, local, defaultBox, placeOf, labelOf, assigned, current, owner, reserved, members, shared, inUse };
}

export type Directory = ReturnType<typeof directory>;
