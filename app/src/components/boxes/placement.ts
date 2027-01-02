import type { BoxHost, BoxNetwork, Placement, Platform, ReviewedTarget, Target } from "../../core/boxes/types";
import type { Bot } from "../../core/types";
import { canCreate, hasFailed } from "./words";

export const platforms = {
  pve: "Proxmox VE",
  nas: "TrueNAS",
  hv: "Hyper-V",
  vs: "VMware vSphere",
  vb: "VirtualBox",
  docker: "Docker",
} satisfies Record<Platform, string>;

export const platformOf = (host: BoxHost) => host.platform ?? "docker";
export const isLocal = ({ address }: Pick<BoxHost, "address">) => address === "local" || /^(unix|npipe):/.test(address);
export const runsAs = (host: BoxHost) => platformOf(host) === "docker" ? "Docker container" : `${platforms[platformOf(host)]} VM`;
export const same = (a: Target | null | undefined, b: Target | null | undefined) => a?.host === b?.host && a?.box === b?.box;
export const listOf = (bots: readonly Pick<Bot, "name">[]) => new Intl.ListFormat("en").format(bots.map(({ name }) => name));

export function freeName(base: string, taken: readonly string[]): string {
  const names = [base, ...taken.map((_, index) => `${base}-${index + 2}`)];
  return names.find((name) => !taken.includes(name)) ?? base;
}

/** Keep the identity from selection, including while a Bot picker is open. */
export type SelectedTarget = Target & { readonly instanceId: string | undefined };

export interface ComputerRequest {
  readonly host: BoxHost;
  readonly name: string;
  readonly bot: Pick<Bot, "id" | "name"> | undefined;
  readonly isPrivate: boolean;
}

export function directory(hosts: readonly BoxHost[], placement: Placement, roster: readonly Bot[], location: "local" | "home" = "local", network: BoxNetwork | null = null) {
  const inHome = location === "home";
  const machine = network ? "Your network" : inHome ? "Home server" : "This PC";
  const here = inHome ? "the Home server" : "this PC";
  const { defaultBox, assignments, privateBoxes } = placement;
  const bots = roster.filter((bot) => !bot.hidden && !bot.shared);
  const local = hosts.filter(isLocal);
  const places = hosts.flatMap(({ name: host, boxes }) => boxes.map((box) => ({ box, target: { host, box: box.name, instanceId: box.instanceId } })));

  const placeOf = (name: string) => {
    if (!local.some((host) => host.name === name)) return name;
    return local.length > 1 ? `${machine} (${name})` : machine;
  };
  const labelOf = (target: Target | null) => target ? `${target.box} · ${placeOf(target.host)}` : `Directly on ${here}`;
  const assigned = (id: string) => assignments.find(({ bot }) => bot === id)?.target ?? null;
  const current = (id: string) => assigned(id) ?? defaultBox;
  const owner = (target: Target) => privateBoxes.find((entry) => same(entry.target, target))?.bot ?? places.find((place) => same(place.target, target))?.box.privateBot;
  const reserved = (id: string) => privateBoxes.find((item) => item.bot === id)?.target ?? places.find(({ target }) => owner(target) === id)?.target;
  const select = (target: Target): SelectedTarget => places.find((place) => same(place.target, target))?.target ?? { ...target, instanceId: undefined };
  const review = (target: SelectedTarget | null): ReviewedTarget | null | undefined => {
    if (!target) return null;
    const box = places.find((place) => same(place.target, target))?.box;
    if (!box?.instanceId || hasFailed(box) || box.instanceId !== target.instanceId) return undefined;
    return { ...target, instanceId: box.instanceId };
  };
  const canProvision = ({ host, name, bot, isPrivate }: ComputerRequest) => {
    const latest = hosts.find((item) => item.name === host.name);
    if (!latest || !canCreate(latest) || latest.address !== host.address || platformOf(latest) !== platformOf(host)) return false;
    if (JSON.stringify(latest.settings) !== JSON.stringify(host.settings) || latest.boxes.some((box) => box.name === name)) return false;
    if (!bot) return !isPrivate;
    return bots.some((item) => item.id === bot.id && item.name === bot.name) && (!isPrivate || !reserved(bot.id));
  };
  const members = (target: Target | null) => target ? bots.filter(({ id }) => same(current(id), target)) : [];
  const shared = places.filter(({ box, target }) => !owner(target) && !hasFailed(box)).map(({ target }) => target);
  /** The computers that agentd refuses to delete, because Bots depend on them. */
  const inUse = (target: Target) => same(target, defaultBox) || bots.some(({ id }) => same(assigned(id), target));

  return { inHome, network, machine, here, hosts, bots, local, defaultBox, placeOf, labelOf, assigned, current, owner, reserved, members, shared, inUse, select, review, canProvision };
}

export type Directory = ReturnType<typeof directory>;
