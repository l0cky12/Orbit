import type { Db } from '../db.js';
import { errorMessage } from '../logger.js';
import { cut, render, renderText } from '../output.js';
import type { Secrets } from '../secrets.js';
import type { ProviderSkill, ProviderSkills } from './installed-skills.js';
import { noSuchSkill, SkillError } from './skill-file.js';
import type { BrokenSkill, Skill, SkillList, SkillSource, SkillSummary } from './skills.js';

const MAX_NAME_BYTES = 80;
const MAX_DESCRIPTION_BYTES = 1_024;

export type Decision = 'approved' | 'rejected';
type Decided = { id: string; slug: string; provider: string; decision: Decision };
type Pulled = ProviderSkill & { provider: string };
export type PulledSkill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  provider: string;
  folder: string;
  state: 'pending' | Decision;
  /** It waits because it changed since the user approved it. */
  isUpdate: boolean;
};
/** Everything `skill_load` can show a Bot: the whole SKILL.md and the text of each helper file, cut where `skill_load` cuts them. */
export type SkillReview = { source: string; files: { name: string; text: string }[] };
export type PulledSkills = { skills: PulledSkill[]; broken: (BrokenSkill & { provider: string })[] };

/**
 * The skills of every provider, as they were at the last pull. Bots get the approved ones only, which are what
 * this class lists as a `SkillSource`. An approval is for one version of a skill: a changed skill waits again.
 * A pull can take seconds, so agentd starts without waiting for the first one. What needs its result waits.
 */
export class PulledSkillStore implements SkillSource {
  readonly #db: Db;
  readonly #providers: ProviderSkills[];
  readonly #secrets: Secrets;
  readonly #outputLimitBytes: number;
  #skills = new Map<string, Pulled>();
  #broken: PulledSkills['broken'] = [];
  #lastPull: Promise<void> = Promise.resolve();

  constructor(db: Db, providers: ProviderSkills[], secrets: Secrets, outputLimitBytes: number) {
    this.#db = db;
    this.#providers = providers;
    this.#secrets = secrets;
    this.#outputLimitBytes = outputLimitBytes;
  }

  pull(): Promise<void> {
    this.#lastPull = this.#lastPull.then(() => this.#pullNow());
    return this.#lastPull;
  }

  async overview(): Promise<PulledSkills> {
    await this.#lastPull;
    const decisions = this.#decisions();
    const outdated = decisions.filter(({ id, decision }) => decision === 'approved' && !this.#skills.has(id));
    const decided = new Map(decisions.map(({ id, decision }) => [id, decision]));
    const skills = [...this.#skills.values()].map((skill): PulledSkill => {
      const { id, slug, provider, folder } = skill;
      const state = decided.get(id) ?? 'pending';
      const isUpdate = state === 'pending' && outdated.some((old) => old.slug === slug && old.provider === provider);
      return { id, ...this.#summary(skill), folder: this.#secrets.redact(folder), state, isUpdate };
    });
    return { skills, broken: this.#secrets.redactDeep(this.#broken) };
  }

  async review(id: string): Promise<SkillReview> {
    const skill = await this.#pulled(id);
    const limit = this.#outputLimitBytes;
    const files: SkillReview['files'] = [];
    for (const file of skill.files) {
      const captured = await skill.readFile(file, limit + this.#secrets.longestForm);
      files.push({ name: this.#secrets.redact(file), text: render(captured, limit, this.#secrets) });
    }
    return { source: renderText(skill.source, limit, this.#secrets), files };
  }

  /** Approving a version takes the approval away from any other version with the same slug. */
  async decide(id: string, decision: Decision): Promise<void> {
    const { slug, provider } = await this.#pulled(id);
    this.#db.transaction(() => {
      if (decision === 'approved') this.#db.prepare("DELETE FROM skill_decisions WHERE slug = ? AND decision = 'approved'").run(slug);
      this.#db
        .prepare('INSERT INTO skill_decisions (id, slug, provider, decision, decided_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, decision = excluded.decision, decided_at = excluded.decided_at')
        .run(id, slug, provider, decision, new Date().toISOString());
    })();
  }

  async list(): Promise<SkillList> {
    return { skills: (await this.#approved()).map((skill) => this.#summary(skill)), broken: [] };
  }

  async load(slug: string): Promise<{ skill: Skill; source: string }> {
    const skill = await this.#usable(slug);
    const { instructions, files, source } = this.#secrets.redactDeep({ instructions: skill.instructions, files: skill.files, source: skill.source });
    return { skill: { ...this.#summary(skill), instructions, files }, source };
  }

  async readFile(slug: string, file: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    return (await this.#usable(slug)).readFile(file, limit);
  }

  async #pullNow(): Promise<void> {
    const skills = new Map<string, Pulled>();
    const broken = new Map<string, PulledSkills['broken'][number]>();
    const lists = await Promise.allSettled(this.#providers.map((provider) => provider.list()));
    for (const [index, { name: provider }] of this.#providers.entries()) {
      const result = lists[index];
      if (result?.status === 'fulfilled') {
        const unusable = [...result.value.broken];
        for (const skill of result.value.skills) {
          if (this.#secrets.redact(skill.slug) !== skill.slug) unusable.push({ folder: skill.folder, problem: 'the folder name has a secret value in it' });
          else if (!skills.has(skill.id)) skills.set(skill.id, { ...skill, provider });
        }
        for (const skill of unusable) if (!broken.has(skill.folder)) broken.set(skill.folder, { ...skill, provider });
      } else {
        broken.set(provider, { folder: provider, problem: errorMessage(result?.reason), provider });
      }
    }
    this.#skills = new Map([...skills].sort(([, a], [, b]) => a.slug.localeCompare(b.slug)));
    this.#broken = [...broken.values()];
  }

  #decisions(): Decided[] {
    return this.#db.prepare<[], Decided>('SELECT id, slug, provider, decision FROM skill_decisions').all();
  }

  #approvedIds(): Set<string> {
    return new Set(this.#decisions().flatMap(({ id, decision }) => (decision === 'approved' ? [id] : [])));
  }

  async #approved(): Promise<Pulled[]> {
    if (this.#approvedIds().size === 0) return [];
    await this.#lastPull;
    const approved = this.#approvedIds();
    return [...this.#skills.values()].filter(({ id }) => approved.has(id));
  }

  async #usable(slug: string): Promise<Pulled> {
    const skill = (await this.#approved()).find((candidate) => candidate.slug === slug);
    if (!skill) throw noSuchSkill();
    return skill;
  }

  async #pulled(id: string): Promise<Pulled> {
    await this.#lastPull;
    const skill = this.#skills.get(id);
    if (!skill) throw new SkillError('missing', 'this version of the skill is no longer installed. Refresh the skills to see the current ones.');
    return skill;
  }

  /** Cut after the secrets are hidden, because half a secret is not recognized as one. */
  #summary({ slug, name, description, provider }: Pulled): SkillSummary & { provider: string } {
    return {
      slug,
      name: cut(this.#secrets.redact(name), MAX_NAME_BYTES, '…'),
      description: cut(this.#secrets.redact(description), MAX_DESCRIPTION_BYTES, '…'),
      provider,
    };
  }
}
