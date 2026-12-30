import type { Bot } from "./types";

/** A card of the sidebar: the chat of one Bot, or a room. */
export interface Entry {
  readonly kind: "bot" | "room";
  readonly id: string;
}

/** The section with the empty name holds what is in no section. It comes last. */
export interface Group {
  readonly name: string;
  readonly entries: readonly Entry[];
}

/** agentd keeps no place for a room, so the sidebar notes the Bot above it. Without one, the room is at the top of its section. */
export interface RoomPlace {
  readonly id: string;
  readonly section: string;
  readonly after: string | null;
}

/** The place of a Bot is in the list of Bots, which Skydocked Home shares between devices. This holds everything else. */
export interface SidebarLayout {
  readonly sections: readonly string[];
  readonly collapsed: readonly string[];
  readonly rooms: readonly RoomPlace[];
}

export const emptyLayout: SidebarLayout = { sections: [], collapsed: [], rooms: [] };

/** Where a card goes: before another card of the section, or to its end. */
export interface Spot {
  readonly section: string;
  readonly before: Entry | null;
}

type Placed = Pick<Bot, "id" | "section">;

export const isPinned = (bot: Pick<Bot, "primary" | "pinned">) => Boolean(bot.primary || bot.pinned);
export const sameEntry = (one: Entry | null | undefined, other: Entry | null | undefined) => one?.kind === other?.kind && one?.id === other?.id;

export const sectionsOf = (bots: readonly Placed[], layout: SidebarLayout): string[] =>
  [...new Set([...layout.sections, ...bots.flatMap(({ section }) => section || [])])];

export function groupsOf(bots: readonly Bot[], rooms: readonly string[], layout: SidebarLayout): Group[] {
  const names = [...sectionsOf(bots, layout), ""];
  const listed = bots.filter((bot) => !bot.hidden && !isPinned(bot));
  const known = new Set(rooms);
  const placed = layout.rooms.filter(({ id }) => known.has(id)).map((place) => ({ ...place, section: names.includes(place.section) ? place.section : "" }));
  const strays = rooms.filter((id) => !placed.some((place) => place.id === id));
  return names.map((name) => {
    const members = listed.filter(({ section }) => (section ?? "") === name);
    const here = placed.filter(({ section }) => section === name).map(({ id, after }) => ({ id, after: above(bots, members, after) }));
    const roomsAfter = (bot: string | null): Entry[] => here.filter(({ after }) => after === bot).map(({ id }) => ({ kind: "room", id }));
    return {
      name,
      entries: [
        ...roomsAfter(null),
        ...members.flatMap(({ id }): Entry[] => [{ kind: "bot", id }, ...roomsAfter(id)]),
        ...(name === "" ? strays : []).map((id): Entry => ({ kind: "room", id })),
      ],
    };
  });
}

/** The Bot that a room shows under. When its own one is pinned, archived or elsewhere, that is the nearest one above it. */
function above(bots: readonly Placed[], members: readonly Placed[], after: string | null): string | null {
  if (after === null) return null;
  const at = bots.findIndex(({ id }) => id === after);
  // Another device deleted the Bot, so nothing says where it was.
  if (at < 0) return members.at(-1)?.id ?? null;
  return bots.slice(0, at + 1).findLast(({ id }) => members.some((member) => member.id === id))?.id ?? null;
}

/** Call it before a Bot is deleted. Afterwards nothing says where the Bot was, and the rooms under it would lose their place. */
export function withoutBot(bots: readonly Bot[], layout: SidebarLayout, botId: string): SidebarLayout {
  const bot = bots.find(({ id }) => id === botId);
  const members = bots.filter((other) => other.id !== botId && !other.hidden && !isPinned(other) && (other.section ?? "") === (bot?.section ?? ""));
  return { ...layout, rooms: layout.rooms.map((room) => (room.after === botId ? { ...room, after: above(bots, members, botId) } : room)) };
}

export function moveEntry(groups: readonly Group[], entry: Entry, { section, before }: Spot): Group[] {
  if (sameEntry(entry, before)) return [...groups];
  return groups.map(({ name, entries }) => {
    const others = entries.filter((each) => !sameEntry(each, entry));
    if (name !== section) return { name, entries: others };
    const at = before ? others.findIndex((each) => sameEntry(each, before)) : -1;
    return { name, entries: others.toSpliced(at < 0 ? others.length : at, 0, entry) };
  });
}

/** One step up or down, and over the edge of a section into the next one. Null at either end of the list. */
export function stepOf(groups: readonly Group[], entry: Entry, by: 1 | -1): Spot | null {
  const inGroup = groups.findIndex(({ entries }) => entries.some((each) => sameEntry(each, entry)));
  const group = groups[inGroup];
  if (!group) return null;
  const at = group.entries.findIndex((each) => sameEntry(each, entry));
  if (by === -1 && at > 0) return { section: group.name, before: group.entries[at - 1] ?? null };
  if (by === 1 && at < group.entries.length - 1) return { section: group.name, before: group.entries[at + 2] ?? null };
  const next = groups[inGroup + by];
  if (!next) return null;
  return { section: next.name, before: by === 1 ? (next.entries[0] ?? null) : null };
}

/** The two halves that are saved: the order and section of the Bots, and the places of the rooms. */
export function placesIn(groups: readonly Group[], layout: SidebarLayout) {
  const bots: { id: string; section: string }[] = [];
  const rooms: RoomPlace[] = [];
  for (const { name, entries } of groups) {
    let after: string | null = null;
    for (const { kind, id } of entries) {
      if (kind === "bot") bots.push({ id, section: name });
      if (kind === "bot") after = id;
      else rooms.push({ id, section: name, after });
    }
  }
  // A room that agentd has not listed yet keeps its place.
  const unknown = layout.rooms.filter(({ id }) => !rooms.some((room) => room.id === id));
  return { bots, rooms: [...rooms, ...unknown] };
}

/** Gives the listed Bots their new sections and order. Every other Bot stays where it is. */
export const primaryOf = <T extends Pick<Bot, "primary">>(bots: readonly T[]): T | undefined => bots.find((bot) => bot.primary) ?? bots[0];

export function withPrimary(bots: readonly Bot[], botId: string): readonly Bot[] {
  if (!bots.some(({ id, primary }) => id === botId && !primary)) return bots;
  return bots.map((bot) => {
    if (bot.id === botId) return { ...bot, primary: true, hidden: false };
    const { primary, ...rest } = bot;
    return primary ? { ...rest, pinned: true } : bot;
  });
}

export function arranged(bots: readonly Bot[], order: readonly { readonly id: string; readonly section: string }[]): Bot[] {
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const wanted = order.flatMap(({ id, section }) => {
    const bot = byId.get(id);
    if (!bot) return [];
    if ((bot.section ?? "") === section) return [bot];
    const { section: _, ...rest } = bot;
    return [section ? { ...rest, section } : rest];
  });
  const moving = new Set(wanted.map(({ id }) => id));
  const queue = wanted.values();
  return bots.map((bot) => (moving.has(bot.id) ? (queue.next().value ?? bot) : bot));
}
