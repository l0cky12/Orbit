import type { Access, Category } from "./types";

type Bots = readonly string[] | null;
type Named = readonly { readonly id: string; readonly name: string }[];

export const CATEGORIES: readonly { readonly id: Category; readonly label: string; readonly note: string }[] = [
  { id: "work", label: "Work", note: "Office files, plans and meetings" },
  { id: "personal", label: "Personal", note: "Home, trips and everyday life" },
  { id: "other", label: "Other", note: "School, writing, design, code and the rest" },
];

/** A Bot that the user deleted can still be in the list. */
const known = (bots: Bots, all: Named): Bots => bots && all.flatMap(({ id }) => (bots.includes(id) ? [id] : []));

/** The Bots that every one of these skills is for, or undefined when they differ. */
export function commonBots(skills: readonly Pick<Access, "bots">[], all: Named): Bots | undefined {
  const [first = null, ...rest] = skills.map(({ bots }) => known(bots, all));
  return rest.every((bots) => JSON.stringify(bots) === JSON.stringify(first)) ? first : undefined;
}

export function whoCan(bots: Bots | undefined, all: Named): string {
  if (bots === undefined) return "Mixed";
  const ids = known(bots, all);
  if (ids === null) return "All Bots";
  if (ids.length === 1) return `${all.find(({ id }) => id === ids[0])?.name} only`;
  return ids.length === 0 ? "No Bots" : `${ids.length} Bots`;
}

/** Picking a Bot while everyone has the skill narrows it to that Bot. Picking the last missing one gives it to all, also to Bots made later. */
export function pickBot(bots: Bots | undefined, id: string, all: Named): Bots {
  const now = known(bots ?? [], all) ?? [];
  const next = now.includes(id) ? now.filter((other) => other !== id) : [...now, id];
  return next.length === all.length ? null : next;
}
