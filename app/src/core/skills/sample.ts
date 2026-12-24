import type { Skill, SkillService } from "./types";

const samples: readonly Skill[] = [
  {
    slug: "meeting-notes",
    name: "Meeting notes",
    description: "Use when someone pastes a transcript or rough notes from a meeting.",
    instructions: "1. List the decisions first.\n2. Then list each action with its owner and its date.\n3. End with the open questions.",
    files: ["example.md"],
  },
  {
    slug: "weekly-report",
    name: "Weekly report",
    description: "Use to write the Friday report from the work of the week.",
    instructions: "Keep the report under 200 words.\n\nWrite what shipped, what slipped, and what comes next.",
    files: [],
  },
];

/** The browser preview has no agentd, so its skills last until the page is closed. */
export function createSampleSkills(): SkillService {
  const skills = new Map(samples.map((skill) => [skill.slug, skill]));
  const found = (slug: string) => {
    const skill = skills.get(slug);
    if (!skill) throw new Error(`There is no skill ${slug}`);
    return skill;
  };
  const keep = (skill: Skill) => {
    skills.set(skill.slug, skill);
    return skill;
  };
  return {
    listSkills: async () => ({
      skills: [...skills.values()]
        .map(({ slug, name, description }) => ({ slug, name, description }))
        .sort((a, b) => a.slug.localeCompare(b.slug)),
      broken: [],
    }),
    loadSkill: async (slug) => found(slug),
    async createSkill(slug, text) {
      if (skills.has(slug)) throw new Error(`The skill ${slug} already exists`);
      return keep({ slug, ...text, files: [] });
    },
    saveSkill: async (slug, text) => keep({ ...found(slug), ...text }),
    async deleteSkill(slug) {
      skills.delete(slug);
    },
  };
}
