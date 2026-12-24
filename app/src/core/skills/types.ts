export interface SkillText {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

export interface SkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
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
  readonly skills: readonly SkillSummary[];
  readonly broken: readonly BrokenSkill[];
}

export interface SkillService {
  listSkills(): Promise<SkillList>;
  loadSkill(slug: string): Promise<Skill>;
  createSkill(slug: string, text: SkillText): Promise<Skill>;
  saveSkill(slug: string, text: SkillText): Promise<Skill>;
  deleteSkill(slug: string): Promise<void>;
}
