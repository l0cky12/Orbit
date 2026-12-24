import type { DaemonClient } from '../api/client';
import type { Skill, SkillSummary, SkillText } from '../api/schema';

const READS_AT_ONCE = 4;

/** Finds the skills that have every word of the query. A match in the name comes first, then the description, then the instructions. */
export function findSkills(skills: readonly SkillSummary[], query: string, instructions: ReadonlyMap<string, string> = new Map()): SkillSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rankOf = ({ slug, name, description }: SkillSummary) => {
    const named = `${name} ${slug}`;
    const texts = [named, `${named} ${description}`, `${named} ${description} ${instructions.get(slug) ?? ''}`];
    return texts.findIndex((text) => words.every((word) => text.toLowerCase().includes(word)));
  };
  const ranked = skills.map((skill) => ({ skill, rank: rankOf(skill) }));
  return ranked
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ skill }) => skill);
}

/** The list from the daemon has no instructions, so a search reads each skill. One that cannot be read keeps its text from `known`, if there is one. */
export async function readInstructions(read: (slug: string) => Promise<Skill>, skills: readonly SkillSummary[], known: ReadonlyMap<string, string> = new Map()): Promise<Map<string, string>> {
  const found = new Map(known);
  const waiting = skills.map(({ slug }) => slug);
  const work = async () => {
    for (let slug = waiting.shift(); slug !== undefined; slug = waiting.shift()) {
      const skill = await read(slug).catch(() => null);
      if (skill) found.set(slug, skill.instructions);
    }
  };
  await Promise.all(Array.from({ length: READS_AT_ONCE }, work));
  return found;
}

/** The folder that the desktop app also suggests for this name. */
export const slugOf = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 64)
    .replace(/-$/, '');

/** `folder` is null until the user types one, and then follows the name. */
export type Draft = SkillText & { folder: string | null };

export const draftOf = (skill: Skill | null): Draft => ({
  name: skill?.name ?? '',
  description: skill?.description ?? '',
  instructions: skill?.instructions ?? '',
  folder: skill?.slug ?? null,
});

export const folderOf = ({ folder, name }: Draft): string => folder ?? slugOf(name);

export const isComplete = (draft: Draft): boolean => [draft.name, draft.description, draft.instructions, folderOf(draft)].every((text) => text.trim() !== '');

export const isChanged = (draft: Draft, skill: Skill | null): boolean => {
  const saved = draftOf(skill);
  return draft.name !== saved.name || draft.description !== saved.description || draft.instructions !== saved.instructions || draft.folder !== saved.folder;
};

/** A new skill never replaces one that has the same folder. */
export function saveDraft(client: Pick<DaemonClient, 'createSkill' | 'saveSkill'>, draft: Draft, skill: Skill | null): Promise<Skill> {
  const text = { name: draft.name.trim(), description: draft.description.trim(), instructions: draft.instructions.trim() };
  return skill ? client.saveSkill(skill.slug, text) : client.createSkill({ slug: folderOf(draft).trim(), ...text });
}
