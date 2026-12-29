import { emptyLayout, groupsOf, isPinned, moveEntry, placesIn, sectionsOf, stepOf, withoutBot, type Entry, type Group, type SidebarLayout, type Spot } from "../core/arrangement";
import { team } from "../components/multi-agent/state";
import type { Bot } from "../core/types";
import { announce, toast } from "./overlay-state";
import { core, view } from "./session";

export const UNGROUPED = "Ungrouped";
export const titleOf = (section: string) => section || UNGROUPED;

const layoutNow = () => view.get().sidebar ?? emptyLayout;
const setLayout = (patch: Partial<SidebarLayout>) => view.set({ sidebar: { ...layoutNow(), ...patch } });
const botOf = (id: string) => core.snapshot().bots.find((bot) => bot.id === id);

export const groupsNow = () => groupsOf(core.snapshot().bots, team.get().rooms.map(({ id }) => id), layoutNow());
export const sectionNames = () => sectionsOf(core.snapshot().bots, layoutNow());

export const nameOf = ({ kind, id }: Entry) => (kind === "bot" ? botOf(id)?.name : team.get().rooms.find((room) => room.id === id)?.title) ?? "";

function save(groups: readonly Group[]) {
  const { bots, rooms } = placesIn(groups, layoutNow());
  setLayout({ sections: groups.flatMap(({ name }) => name || []), rooms });
  core.arrangeBots(bots);
}

/** The section of a card. A pinned Bot has one too, although it shows at the top. */
export const sectionOf = (entry: Entry) =>
  entry.kind === "bot" ? (botOf(entry.id)?.section ?? "") : (groupsNow().find(({ entries }) => entries.some(({ kind, id }) => kind === "room" && id === entry.id))?.name ?? "");

export function moveTo(entry: Entry, spot: Spot) {
  const bot = entry.kind === "bot" ? botOf(entry.id) : undefined;
  if (bot?.primary) return;
  if (bot && (isPinned(bot) || bot.hidden)) {
    core.arrangeBots([{ id: bot.id, section: spot.section }]);
    keepSections();
    const place = spot.section ? `It goes to ${spot.section}` : "It leaves its section";
    return toast(bot.hidden ? `${bot.name} is archived. ${place} when you unarchive it.` : `${bot.name} stays pinned. ${place} when you unpin it.`);
  }
  save(moveEntry(groupsNow(), entry, spot));
  announce(`${nameOf(entry)} moved${sectionNames().length > 0 ? ` in ${titleOf(spot.section)}` : ""}`);
}

export const canStep = (entry: Entry, by: 1 | -1) => stepOf(groupsNow(), entry, by) !== null;
export function step(entry: Entry, by: 1 | -1) {
  const spot = stepOf(groupsNow(), entry, by);
  if (spot) moveTo(entry, spot);
}

export function forgetPlace(botId: string, before: readonly Bot[]) {
  const layout = layoutNow();
  if (layout.rooms.some(({ after }) => after === botId)) setLayout(withoutBot(before, layout, botId));
}

/** A section that came with a Bot stays when the Bot leaves it, or is deleted. */
export function keepSections() {
  const names = sectionNames();
  if (names.length > layoutNow().sections.length) setLayout({ sections: names });
}

/** Throws the reason when the name is taken, so the dialog can show it. */
function checkName(name: string, current = "") {
  const taken = [...sectionNames(), UNGROUPED].find((each) => each !== current && each.toLowerCase() === name.toLowerCase());
  if (taken) throw new Error(`There is already a section called ${taken}.`);
}

export function addSection(name: string, entry?: Entry) {
  checkName(name);
  setLayout({ sections: [...sectionNames(), name] });
  if (entry) moveTo(entry, { section: name, before: null });
}

const everyBotIn = (section: string) => core.snapshot().bots.filter((bot) => bot.section === section);
const swapped = (names: readonly string[], from: string, to: readonly string[]) => names.flatMap((name) => (name === from ? to : name));

export function renameSection(from: string, to: string) {
  if (from === to) return;
  checkName(to, from);
  const { collapsed, rooms } = layoutNow();
  setLayout({
    sections: swapped(sectionNames(), from, [to]),
    collapsed: swapped(collapsed, from, [to]),
    rooms: rooms.map((room) => (room.section === from ? { ...room, section: to } : room)),
  });
  core.arrangeBots(everyBotIn(from).map(({ id }) => ({ id, section: to })));
}

/** Its cards go to the end of the cards without a section, in the same order. */
export function deleteSection(name: string) {
  const groups = groupsNow();
  const entries = groups.find((group) => group.name === name)?.entries ?? [];
  const pinned = everyBotIn(name).map(({ id }) => ({ id, section: "" }));
  save(groups.flatMap((group) => (group.name === name ? [] : group.name === "" ? { name: "", entries: [...group.entries, ...entries] } : group)));
  core.arrangeBots(pinned);
  setLayout({ collapsed: layoutNow().collapsed.filter((each) => each !== name) });
}

export function stepSection(name: string, by: 1 | -1) {
  const names = sectionNames();
  const at = names.indexOf(name);
  const other = names[at + by];
  if (at < 0 || other === undefined) return;
  setLayout({ sections: names.map((each) => (each === name ? other : each === other ? name : each)) });
}

export function toggleSection(name: string) {
  const { collapsed } = layoutNow();
  setLayout({ collapsed: collapsed.includes(name) ? collapsed.filter((each) => each !== name) : [...collapsed, name] });
}

/** Puts a room that was just made under the Bot that it was made on. */
export function placeUnder(room: string, botId: string) {
  const group = groupsNow().find(({ entries }) => entries.some(({ kind, id }) => kind === "bot" && id === botId));
  if (!group) return;
  const at = group.entries.findIndex(({ kind, id }) => kind === "bot" && id === botId);
  save(moveEntry(groupsNow(), { kind: "room", id: room }, { section: group.name, before: group.entries[at + 1] ?? null }));
}
