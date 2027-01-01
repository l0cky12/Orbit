import { errorMessage, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { cut, render, renderText } from '../output.js';
import type { ALL_SCOPES, Scope } from '../memory.js';
import type { Secrets } from '../secrets.js';
import type { ProviderSkill, ProviderSkills } from './installed-skills.js';
import { obsidian } from './obsidian.js';
import type { Access, AccessChange, Category, Described, Group, SkillAccess } from './skill-access.js';
import { noSuchSkill, SkillError } from './skill-file.js';
import { shorten, type BrokenSkill, type Skill, type SkillList, type SkillSource, type SkillSummary } from './skills.js';

const MAX_NAME_BYTES = 80;
const MAX_DESCRIPTION_BYTES = 1_024;

type Pulled = ProviderSkill & { provider: string };
export type PulledSkill = Access & {
  id: string;
  slug: string;
  name: string;
  description: string;
  summary: string;
  category: Category;
  provider: string;
  folder: string;
  /** The providers that have a different skill with this slug, which no Bot gets. */
  others: string[];
  /** What desktop apps from before the switches show. */
  state: 'approved' | 'rejected';
  isUpdate: false;
};
/** Everything `skill_load` can show a Bot: the whole SKILL.md and the text of each helper file, cut where `skill_load` cuts them. */
export type SkillReview = { source: string; files: { name: string; text: string }[] };
export type PulledSkills = {
  skills: PulledSkill[];
  broken: (BrokenSkill & { provider: string })[];
  groups: Record<Group, Access>;
  obsidian: (Access & { slug: string })[];
  /** Some skills have no category yet, and a model is choosing one. */
  isSorting: boolean;
};
/** Files each skill in a category, with a short summary. A skill it leaves out stays unsorted until the next pull. */
export type Sort = (skills: (Described & { name: string })[], file: (skill: Described, filed: { category: Category; summary: string }) => void, stop: AbortSignal) => Promise<void>;

/**
 * The skills of every provider, as they were at the last pull. The user installed them, so Bots get them without an
 * approval, unless `SkillAccess` says otherwise. The first provider that has a slug wins it, in the order of the
 * providers, so the same copy wins after a refresh, a restart or an edit.
 * A pull can take seconds, so agentd starts without waiting for the first one. What needs its result waits.
 */
export class PulledSkillStore implements SkillSource {
  readonly #access: SkillAccess;
  readonly #providers: ProviderSkills[];
  readonly #secrets: Secrets;
  readonly #outputLimitBytes: number;
  readonly #logger: Pick<Logger, 'info'> | undefined;
  #skills = new Map<string, Pulled & { others: string[] }>();
  #broken: PulledSkills['broken'] = [];
  #lastPull: Promise<void> = Promise.resolve();
  #sort: { run: Sort; stop: AbortSignal } | undefined;
  #sorting: Promise<void> | undefined;

  constructor(access: SkillAccess, providers: ProviderSkills[], secrets: Secrets, outputLimitBytes: number, logger?: Pick<Logger, 'info'>) {
    this.#access = access;
    this.#providers = providers;
    this.#secrets = secrets;
    this.#outputLimitBytes = outputLimitBytes;
    this.#logger = logger;
  }

  pull(): Promise<void> {
    this.#lastPull = this.#lastPull.then(() => this.#pullNow()).then(() => this.#sortNew());
    return this.#lastPull;
  }

  /** Sorts what the last pull found, and then what each later one finds. */
  sortWith(run: Sort, stop: AbortSignal): void {
    this.#sort = { run, stop };
    this.#lastPull = this.#lastPull.then(() => this.#sortNew());
  }

  async overview(): Promise<PulledSkills> {
    await this.#lastPull;
    const settings = this.#access.settings('provider');
    const groups = this.#access.groups();
    const skills = [...this.#skills.values()].map((skill): PulledSkill => {
      const { id, slug, folder, others } = skill;
      const { category, summary, enabled, bots } = settings(slug);
      const shown = this.#summary(skill);
      return {
        id, ...shown, summary: summary ?? shorten(shown.description), category, enabled, bots, others,
        folder: this.#secrets.redact(folder), state: enabled && groups[category].enabled ? 'approved' : 'rejected', isUpdate: false,
      };
    });
    const obsidianSettings = this.#access.settings('obsidian');
    const bundled = (await obsidian.list()).skills.map(({ slug }) => {
      const { enabled, bots } = obsidianSettings(slug);
      return { slug, enabled, bots };
    });
    return { skills, broken: this.#secrets.redactDeep(this.#broken), groups, obsidian: bundled, isSorting: this.#sorting !== undefined };
  }

  async review(id: string): Promise<SkillReview> {
    await this.#lastPull;
    const skill = [...this.#skills.values()].find((candidate) => candidate.id === id);
    if (!skill) throw new SkillError('missing', 'this version of the skill is no longer installed. Refresh the skills to see the current ones.');
    const limit = this.#outputLimitBytes;
    const files: SkillReview['files'] = [];
    for (const file of skill.files) {
      const captured = await skill.readFile(file, limit + this.#secrets.longestForm);
      files.push({ name: this.#secrets.redact(file), text: render(captured, limit, this.#secrets) });
    }
    return { source: renderText(skill.source, limit, this.#secrets), files };
  }

  async change(change: AccessChange, hasBot: (id: string) => boolean): Promise<void> {
    await this.#lastPull;
    if (change.kind === 'skill' ? !this.#skills.has(change.slug) : change.kind === 'obsidian' && !obsidian.has(change.slug)) throw noSuchSkill();
    this.#access.change(change, hasBot, this.#skills.keys());
  }

  async list(reader: Scope | typeof ALL_SCOPES = null): Promise<SkillList> {
    await this.#lastPull;
    const allowed = this.#access.allowed('provider', reader);
    const settings = this.#access.settings('provider');
    const skills = [...this.#skills.values()].flatMap((skill) => {
      const limits = allowed(skill.slug);
      const { summary } = settings(skill.slug);
      return limits ? [{ ...this.#summary(skill), ...(summary && { summary }), ...limits }] : [];
    });
    return { skills, broken: [] };
  }

  async load(slug: string, reader: Scope = null): Promise<{ skill: Skill; source: string }> {
    const skill = await this.#usable(slug, reader);
    const { instructions, files, source } = this.#secrets.redactDeep({ instructions: skill.instructions, files: skill.files, source: skill.source });
    return { skill: { ...this.#summary(skill), instructions, files }, source };
  }

  async readFile(slug: string, file: string, limit: number, reader: Scope = null): Promise<{ bytes: Buffer; truncated: boolean }> {
    return (await this.#usable(slug, reader)).readFile(file, limit);
  }

  async #pullNow(): Promise<void> {
    const skills = new Map<string, Pulled & { others: string[] }>();
    const broken = new Map<string, PulledSkills['broken'][number]>();
    const lists = await Promise.allSettled(this.#providers.map((provider) => provider.list()));
    for (const [index, { name: provider }] of this.#providers.entries()) {
      const result = lists[index];
      if (result?.status === 'fulfilled') {
        const unusable = [...result.value.broken];
        for (const skill of result.value.skills) {
          const winner = skills.get(skill.slug);
          if (this.#secrets.redact(skill.slug) !== skill.slug) unusable.push({ folder: skill.folder, problem: 'the folder name has a secret value in it' });
          else if (!winner) skills.set(skill.slug, { ...skill, provider, others: [] });
          else if (winner.id !== skill.id && !winner.others.includes(provider)) winner.others.push(provider);
        }
        for (const skill of unusable) if (!broken.has(skill.folder)) broken.set(skill.folder, { ...skill, provider });
      } else {
        broken.set(provider, { folder: provider, problem: errorMessage(result?.reason), provider });
      }
    }
    this.#skills = new Map([...skills].sort(([a], [b]) => a.localeCompare(b)));
    this.#broken = [...broken.values()];
  }

  /**
   * Runs beside the pull, because a model takes seconds and a Bot can use an unsorted skill. Then it looks for skills
   * that arrived in the meantime. `asked` keeps it from asking again about one that the model left out.
   */
  #sortNew(asked: string[] = []): void {
    const sort = this.#sort;
    if (!sort || sort.stop.aborted || this.#sorting) return;
    const skills = this.#access.unsorted([...this.#skills.values()].map((skill) => this.#summary(skill))).filter(({ slug }) => !asked.includes(slug));
    if (skills.length === 0) return;
    this.#sorting = sort.run(skills, (skill, filed) => {
      if (!sort.stop.aborted) this.#access.file(skill, filed);
    }, sort.stop)
      .catch((error: unknown) => this.#logger?.info('the skills were not sorted', describeError(error)))
      .finally(() => {
        this.#sorting = undefined;
        this.#sortNew([...asked, ...skills.map(({ slug }) => slug)]);
      });
  }

  async #usable(slug: string, reader: Scope): Promise<Pulled> {
    await this.#lastPull;
    const skill = this.#skills.get(slug);
    if (!skill || !this.#access.allowed('provider', reader)(slug)) throw noSuchSkill();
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
