import { useEffect, useMemo } from "react";
import type { PulledSkill, PulledSkills, SkillSummary } from "../../core/skills/types";
import { pulledSkills, skills, useBotSkills, usePulledSkills } from "../../ui/skills";

export interface SkillRow {
  readonly skill: SkillSummary;
  /** An installed skill, which the user can give to each Bot. */
  readonly choice?: PulledSkill;
  readonly on: boolean;
}

/** The installed skills that this Bot can have. A skill or group that is off for everyone is turned on in Skills. */
function choicesFor({ skills: all, groups }: PulledSkills, botId: string): readonly PulledSkill[] {
  if (!groups) return [];
  return all.filter(({ enabled, category }) => {
    const group = groups[category];
    return enabled && group.enabled && (group.bots === null || group.bots.includes(botId));
  });
}

/** Every skill that this Bot has or can have, by name. */
export function useSkillRows(botId: string) {
  const { list, trouble } = useBotSkills(botId);
  const pulled = usePulledSkills();
  useEffect(() => {
    if (!skills.get().list) void skills.load();
    if (!pulledSkills.get().list) void pulledSkills.load();
  }, []);
  const rows = useMemo((): readonly SkillRow[] | null => {
    if (!list) return null;
    const choices = pulled.list ? choicesFor(pulled.list, botId) : [];
    const chosen = new Set(choices.map(({ slug }) => slug));
    return [
      ...list.skills.filter(({ slug, provider, pack }) => !provider || pack || !chosen.has(slug)).map((skill) => ({ skill, on: true })),
      ...choices.map((choice) => {
        const { slug, name, description, provider, bots } = choice;
        return { skill: { slug, name, description, provider }, choice, on: bots === null || bots.includes(botId) };
      }),
    ].sort((a, b) => a.skill.name.localeCompare(b.skill.name));
  }, [list, pulled.list, botId]);
  return { rows, trouble: list ? "" : trouble, changing: pulled.loading };
}
