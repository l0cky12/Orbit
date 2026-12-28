import { obsidianSkills } from "./obsidian";
import type { MarketService } from "./packs";
import { createSampleMarket } from "./sample-market";
import type { Access, Category, PulledSkill, PulledSkills, PulledSkillService, Skill, SkillSummary, SkillReview, SkillService } from "./types";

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

type SamplePulled = PulledSkill & { readonly instructions: string; readonly files: SkillReview["files"] };

const samplePulled = (provider: string, category: Category, slug: string, name: string, summary: string, more: Partial<SamplePulled> = {}): SamplePulled => ({
  id: `${provider}-${slug}`,
  slug, name, summary, provider, category,
  description: `Use this to ${summary.toLowerCase()}.`,
  instructions: "Ask what is missing first.\n\nThen do the work in small steps.",
  files: [],
  folder: `/home/sam/.${provider === "Claude Code" ? "claude" : provider.toLowerCase()}/skills/${slug}`,
  others: [],
  enabled: true,
  bots: null,
  ...more,
});

const installed: readonly SamplePulled[] = [
  samplePulled("Claude Code", "work", "release-notes", "Release notes", "Turn finished changes into notes", { files: [{ name: "template.md", text: "## New\n\n## Fixed" }] }),
  samplePulled("Codex", "work", "meeting-notes", "Meeting minutes", "Write formal minutes"),
  samplePulled("Claude Code", "work", "slide-deck", "Slide deck", "Make and edit slides", { others: ["Codex"] }),
  samplePulled("Claude Code", "personal", "meal-plan", "Meal plan", "Plan a week of dinners"),
  samplePulled("Codex", "personal", "trip-planner", "Trip planner", "Plan a trip day by day"),
  samplePulled("Claude Code", "other", "code-review", "Code review", "Look for mistakes in a change"),
  samplePulled("Claude Code", "other", "lesson-plan", "Lesson plan", "Plan a class from a topic"),
  samplePulled("OpenCode", "other", "poster", "Poster", "Design a poster to print"),
];

/** What a refresh finds, so that the browser preview can show one. */
const installedLater = samplePulled("Grok", "other", "bug-report", "Bug report", "Turn a complaint into clear steps");

/** The browser preview has no agentd, so its skills last until the page is closed. */
export function createSampleSkills(): SkillService & PulledSkillService & MarketService {
  const market = createSampleMarket();
  let obsidian = false;
  const open: Access = { enabled: true, bots: null };
  const groups: Record<Category | "obsidian", Access> = { work: open, personal: open, other: open, obsidian: open };
  const bundle = new Map(obsidianSkills.map(([slug, description]) => [slug, { slug, name: slug, description, provider: "Obsidian", ...open }]));
  const pulled = new Map(installed.map((skill) => [skill.slug, skill]));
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
  type Shared = Access & Pick<PulledSkill, "slug" | "name" | "description" | "provider">;
  const allowed = (list: Iterable<Shared>, groupOf: (slug: string) => Access): SkillSummary[] =>
    [...list].filter(({ slug, enabled }) => enabled && groupOf(slug).enabled && !skills.has(slug))
      .map(({ slug, name, description, provider, bots }) => ({ slug, name, description, provider, ...(bots && { bots }) }));
  const overview = (): PulledSkills => ({
    skills: [...pulled.values()]
      .map(({ instructions: _instructions, files: _files, ...skill }) => skill)
      .sort((a, b) => a.slug.localeCompare(b.slug)),
    broken: [],
    groups: { ...groups },
    obsidian: [...bundle.values()].map(({ slug, enabled, bots }) => ({ slug, enabled, bots })),
    isSorting: false,
  });
  return {
    ...market,
    async setObsidianSkills(connected) {
      if (connected !== obsidian) {
        groups.obsidian = open;
        for (const [slug, skill] of bundle) bundle.set(slug, { ...skill, ...open });
      }
      obsidian = connected;
    },
    listSkills: async () => ({
      ...(obsidian && { obsidian }),
      skills: [
        ...[...skills.values()].map(({ slug, name, description }) => ({ slug, name, description })),
        ...(obsidian ? allowed(bundle.values(), () => groups.obsidian) : []),
        ...allowed(pulled.values(), (slug) => groups[pulled.get(slug)?.category ?? "other"]),
        ...(await market.listSkillPacks()).downloads.flatMap(({ pack, repository, bots, skills: selected }) =>
          pack.skills.filter(({ id }) => selected.includes(id) && !skills.has(`${pack.id}-${id}`)).map(({ id, name, description }) => ({
            slug: `${pack.id}-${id}`, name, description, provider: pack.name, pack: { repository, id: pack.id, bots },
          }))),
      ].sort((a, b) => a.slug.localeCompare(b.slug)),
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
    listPulledSkills: async () => overview(),
    async refreshPulledSkills() {
      pulled.set(installedLater.slug, pulled.get(installedLater.slug) ?? installedLater);
      return overview();
    },
    async loadPulledSkill(id) {
      const skill = [...pulled.values()].find((candidate) => candidate.id === id);
      if (!skill) throw new Error("This version of the skill is no longer installed");
      const { name, description, instructions, files } = skill;
      return { source: `---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions}`, files };
    },
    async changeSkillAccess(change) {
      const choice = { ...(change.enabled !== undefined && { enabled: change.enabled }), ...(change.bots !== undefined && { bots: change.bots }) };
      if (change.kind === "group") {
        const { group } = change;
        groups[group] = { ...groups[group], ...choice };
        const { bots } = groups[group];
        if (group === "obsidian") for (const [slug, skill] of bundle) bundle.set(slug, { ...skill, bots });
        else for (const [slug, skill] of pulled) if (skill.category === group) pulled.set(slug, { ...skill, bots });
      } else if (change.kind === "obsidian") {
        const skill = bundle.get(change.slug);
        if (skill) bundle.set(change.slug, { ...skill, ...choice });
      } else {
        const skill = pulled.get(change.slug);
        if (skill) pulled.set(change.slug, { ...skill, ...choice, category: change.category ?? skill.category });
      }
      return overview();
    },
  };
}
