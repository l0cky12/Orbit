import type { MarketService } from "./packs";
import { createSampleMarket } from "./sample-market";
import type { PulledSkill, PulledSkillService, Skill, SkillSummary, SkillReview, SkillService } from "./types";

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

const samplePulled: readonly SamplePulled[] = [
  {
    id: "claude-release-notes",
    slug: "release-notes",
    name: "Release notes",
    description: "Use to turn merged changes into notes for users.",
    instructions: "Group the changes by what a user can do now.\n\nLeave out changes that no user can see.",
    files: [{ name: "template.md", text: "## New\n\n## Fixed" }],
    provider: "Claude Code",
    folder: "/home/sam/.claude/skills/release-notes",
    state: "pending",
    isUpdate: false,
  },
  {
    id: "codex-meeting-notes",
    slug: "meeting-notes",
    name: "Meeting minutes",
    description: "Use to write formal minutes.",
    instructions: "List who was there, then each motion and its result.",
    files: [],
    provider: "Codex",
    folder: "/home/sam/.codex/skills/meeting-notes",
    state: "pending",
    isUpdate: false,
  },
];

/** What a refresh finds, so that the browser preview can show one. */
const sampleInstalledLater: SamplePulled = {
  id: "grok-bug-report",
  slug: "bug-report",
  name: "Bug report",
  description: "Use to turn a complaint into steps that show the bug.",
  instructions: "Write the steps, then what happened, then what should happen.",
  files: [],
  provider: "Grok",
  folder: "/home/sam/.grok/skills/bug-report",
  state: "pending",
  isUpdate: false,
};

/** The browser preview has no agentd, so its skills last until the page is closed. */
export function createSampleSkills(): SkillService & PulledSkillService & MarketService {
  const market = createSampleMarket();
  let obsidian = false;
  const bundle: SkillSummary[] = ["obsidian-markdown", "obsidian-bases", "json-canvas", "obsidian-cli", "obsidian-headless", "defuddle", "knap"]
    .map((slug) => ({ slug, name: slug, description: "Obsidian skill", provider: "Obsidian" }));
  const pulled = new Map(samplePulled.map((skill) => [skill.id, skill]));
  const skills = new Map(samples.map((skill) => [skill.slug, skill]));
  const found = (slug: string) => {
    const skill = skills.get(slug);
    if (!skill) throw new Error(`There is no skill ${slug}`);
    return skill;
  };
  const foundPulled = (id: string) => {
    const skill = pulled.get(id);
    if (!skill) throw new Error("This version of the skill is no longer installed");
    return skill;
  };
  const approved = () => [...pulled.values()].filter(({ slug, state }) => state === "approved" && !skills.has(slug));
  const overview = () => ({
    skills: [...pulled.values()]
      .map(({ instructions: _instructions, files: _files, ...skill }) => skill)
      .sort((a, b) => a.slug.localeCompare(b.slug)),
    broken: [],
  });
  const keep = (skill: Skill) => {
    skills.set(skill.slug, skill);
    return skill;
  };
  return {
    ...market,
    async setObsidianSkills(installed) {
      obsidian = installed;
    },
    listSkills: async () => ({
      ...(obsidian && { obsidian }),
      skills: [...skills.values(), ...approved(), ...(obsidian ? bundle : []), ...(await market.listSkillPacks()).downloads.flatMap(({ pack, repository, bots, skills: selected }) =>
        pack.skills.filter(({ id }) => selected.includes(id) && !skills.has(`${pack.id}-${id}`)).map(({ id, name, description }) => ({
          slug: `${pack.id}-${id}`, name, description, provider: pack.name, pack: { repository, id: pack.id, bots },
        })),
      )]
        .map(({ slug, name, description, provider, pack }) => ({ slug, name, description, ...(provider && { provider }), ...(pack && { pack }) }))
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
    listPulledSkills: async () => overview(),
    async refreshPulledSkills() {
      if (!pulled.has(sampleInstalledLater.id)) pulled.set(sampleInstalledLater.id, sampleInstalledLater);
      return overview();
    },
    async loadPulledSkill(id) {
      const { name, description, instructions, files } = foundPulled(id);
      return { source: `---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions}`, files };
    },
    async decidePulledSkill(id, decision) {
      pulled.set(id, { ...foundPulled(id), state: decision === "approve" ? "approved" : "rejected" });
      return overview();
    },
  };
}
