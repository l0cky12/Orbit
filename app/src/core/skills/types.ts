export interface SkillText {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

export interface SkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** The program that an approved pulled skill comes from. The user's own skills have none. */
  readonly provider?: string;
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

/** One version of a skill that a provider has installed. Bots get it only after the user approves that version. */
export interface PulledSkill extends SkillSummary {
  readonly id: string;
  readonly provider: string;
  /** The folder on this computer that holds the skill. */
  readonly folder: string;
  readonly state: "pending" | "approved" | "rejected";
  /** It waits because it changed since the user approved it. */
  readonly isUpdate: boolean;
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
}

export type SkillDecision = "approve" | "reject";

export interface PulledSkillService {
  listPulledSkills(): Promise<PulledSkills>;
  refreshPulledSkills(): Promise<PulledSkills>;
  loadPulledSkill(id: string): Promise<SkillReview>;
  decidePulledSkill(id: string, decision: SkillDecision): Promise<PulledSkills>;
}
