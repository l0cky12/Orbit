import type { Look } from "../types";
import type { SkillSummary } from "./types";

interface Entry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface Pack extends Entry {
  readonly author: string;
  readonly category: string;
  readonly version: string;
  readonly source?: string;
  readonly skills: readonly (Entry & { readonly sha256: string })[];
}

export interface BotTemplate extends Look, Entry {
  readonly category: string;
  readonly instructions: string;
}

interface Catalog {
  readonly repository: string;
  readonly packs: readonly Pack[];
  readonly templates: readonly BotTemplate[];
}

export interface PackSelection {
  readonly skills: readonly string[];
  /** null includes future bots. An explicit list never expands on its own. */
  readonly bots: readonly string[] | null;
}

export interface Download extends PackSelection {
  readonly repository: string;
  readonly revision: string;
  readonly pack: Pack;
}

export interface Market {
  readonly catalogs: readonly Catalog[];
  readonly downloads: readonly Download[];
  readonly problems: readonly { readonly repository: string; readonly message: string }[];
}

interface PackKey {
  readonly repository: string;
  readonly packId: string;
}

export type PackChange = PackKey & (
  | ({ kind: "download"; previous: string | null; version: string } & PackSelection)
  | ({ kind: "access"; previous: string } & PackSelection)
  | { kind: "remove"; previous: string }
);

export interface MarketService {
  listSkillPacks(): Promise<Market>;
  refreshSkillPacks(): Promise<Market>;
  previewSkill(request: PackKey & { version: string; skillId: string }): Promise<{ source: string }>;
  changeSkillPack(change: PackChange): Promise<Market>;
}

export interface PackEntry {
  readonly repository: string;
  readonly pack: Pack;
  readonly download: Download | undefined;
  readonly offline: boolean;
}

export function packEntries(market: Market): PackEntry[] {
  const remaining = new Map(market.downloads.map((saved) => [`${saved.repository}/${saved.pack.id}`, saved]));
  const entries: PackEntry[] = market.catalogs.flatMap(({ repository, packs }) => packs.map((pack) => {
    const key = `${repository}/${pack.id}`;
    const download = remaining.get(key);
    remaining.delete(key);
    return { repository, pack, download, offline: false };
  }));
  // Keep access, removal and local previews available when a catalog or pack goes away.
  for (const download of remaining.values()) entries.push({ repository: download.repository, pack: download.pack, download, offline: true });
  const priority = (entry: PackEntry) => hasUpdate(entry) ? 0 : entry.download ? 1 : 2;
  return entries.sort((a, b) => priority(a) - priority(b));
}

export function hasUpdate({ download, pack }: PackEntry) {
  return !!download && download.pack.version !== pack.version;
}

export function initialSelection({ download, pack }: PackEntry): PackSelection {
  if (download) return { bots: download.bots, skills: download.skills };
  return { bots: null, skills: pack.skills.map(({ id }) => id) };
}

const same = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((id) => b.includes(id)));

/** Only a deliberate review may replace a downloaded version. Changing bot access alone works offline. */
export function packChange(entry: PackEntry, selection: PackSelection, reviewUpdate: boolean): PackChange | null {
  const { download, repository, pack, offline } = entry;
  const { skills, bots } = selection;
  if (skills.length === 0 || bots?.length === 0) return null;
  const key = { repository, packId: pack.id };
  const updating = reviewUpdate && hasUpdate(entry);
  if (download && !updating && skills.every((id) => download.skills.includes(id))) {
    if (same(skills, download.skills) && same(bots, download.bots)) return null;
    return { ...key, ...selection, kind: "access", previous: download.revision };
  }
  if (offline || (hasUpdate(entry) && !updating)) return null;
  return { ...key, ...selection, kind: "download", previous: download?.revision ?? null, version: pack.version };
}

export const toggleId = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

const normalize = (text: string) => text.toLowerCase().replace(/[-_\s]+/g, "");
export const matchesCatalog = (query: string, ...fields: string[]) => {
  const words = query.trim().toLowerCase().split(/\s+/);
  const text = fields.map(normalize).join(" ");
  return words.every((word) => text.includes(normalize(word)));
};

export function matchesPack(query: string, entry: PackEntry) {
  if (!query.trim()) return true;
  const matches = (pack: Pack) => matchesCatalog(query, entry.repository, pack.id, pack.name, pack.description, pack.author, pack.category,
    ...pack.skills.flatMap(({ name, id, description }) => [name, id, description]));
  return matches(entry.pack) || (!!entry.download && hasUpdate(entry) && matches(entry.download.pack));
}

export function visibleToBot(skills: readonly SkillSummary[], botId: string) {
  const visible = skills.filter(({ pack, bots = pack?.bots }) => !bots || bots.includes(botId));
  const packed = new Set(visible.filter(({ pack }) => pack).map(({ slug }) => slug));
  return visible.filter(({ provider, pack, slug }) => !provider || pack || !packed.has(slug));
}
