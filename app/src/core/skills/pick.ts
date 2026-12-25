import type { SkillSummary } from "./types";

export function matchSkills(skills: readonly SkillSummary[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const named = skills.filter(({ name, slug }) => matches(`${name} ${slug}`));
  const described = skills.filter((skill) => !named.includes(skill) && matches(`${skill.name} ${skill.slug} ${skill.description}`));
  return { named, described };
}

/** Every word has to match. A skill whose name matches comes before one that only its description matches. */
export function findSkills(skills: readonly SkillSummary[], query: string): readonly SkillSummary[] {
  const { named, described } = matchSkills(skills, query);
  return [...named, ...described];
}

/** The model knows each skill by its slug, so the message names the slug and not the title. */
const MENTION = /^Use the ([a-z0-9-]+) skill: /;

export const skillIn = (draft: string) => MENTION.exec(draft)?.[1] ?? null;

/** Picking again changes the skill of the message, and the rest of the draft stays. */
export const withSkill = (draft: string, slug: string) => `Use the ${slug} skill: ${draft.replace(MENTION, "")}`;
