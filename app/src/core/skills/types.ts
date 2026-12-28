export interface SkillText {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

export interface SkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** The program that a skill comes from. The user's own skills have none. */
  readonly provider?: string;
  /** The only Bots that may use a provider or Obsidian skill. */
  readonly bots?: readonly string[];
  readonly pack?: { readonly repository: string; readonly id: string; readonly bots: readonly string[] | null };
}

export interface Skill extends SkillSummary, SkillText {
  /** The helper files next to SKILL.md. */
  readonly files: readonly string[];
}

export interface BrokenSkill {
  readonly folder: string;
  readonly problem: string;
}

export interface SkillList {
  readonly obsidian?: boolean;
  readonly skills: readonly SkillSummary[];
  readonly broken: readonly BrokenSkill[];
}

export interface SkillService {
  setObsidianSkills(installed: boolean): Promise<void>;
  listSkills(): Promise<SkillList>;
  loadSkill(slug: string): Promise<Skill>;
  createSkill(slug: string, text: SkillText): Promise<Skill>;
  saveSkill(slug: string, text: SkillText): Promise<Skill>;
  deleteSkill(slug: string): Promise<void>;
}

export type Category = "work" | "personal" | "other";

/** The Bots stay while the switch is off, so turning it on again gives the skill back to them. Null means every Bot. */
export interface Access {
  readonly enabled: boolean;
  readonly bots: readonly string[] | null;
}

/** A skill that a provider has installed. Bots may use it until the user says otherwise. */
export interface PulledSkill extends Access {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly summary: string;
  readonly category: Category;
  readonly provider: string;
  /** The providers that have a different skill with this slug, which no Bot gets. */
  readonly others: readonly string[];
  /** The folder on this computer that holds the skill. */
  readonly folder: string;
}

/** Everything that a Bot can read of a skill, cut where agentd cuts it for a Bot. */
export interface SkillReview {
  /** The whole SKILL.md. */
  readonly source: string;
  readonly files: readonly { readonly name: string; readonly text: string }[];
}

export interface PulledSkills {
  readonly skills: readonly PulledSkill[];
  readonly broken: readonly (BrokenSkill & { readonly provider: string })[];
  /** Missing from an agentd that still asks for approvals. Its skills have no switches either. */
  readonly groups?: Readonly<Record<Category | "obsidian", Access>>;
  readonly obsidian: readonly (Access & { readonly slug: string })[];
  /** A model is choosing the category of new skills. */
  readonly isSorting: boolean;
}

export type AccessChange = Partial<Access> & (
  | { readonly kind: "group"; readonly group: Category | "obsidian" }
  | { readonly kind: "skill"; readonly slug: string; readonly category?: Category }
  | { readonly kind: "obsidian"; readonly slug: string }
);

export interface PulledSkillService {
  listPulledSkills(): Promise<PulledSkills>;
  refreshPulledSkills(): Promise<PulledSkills>;
  loadPulledSkill(id: string): Promise<SkillReview>;
  changeSkillAccess(change: AccessChange): Promise<PulledSkills>;
}
