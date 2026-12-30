import { hash } from 'node:crypto';
import { ALL_SCOPES, type Scope } from '../memory.js';
import { obsidian } from './obsidian.js';
import type { SkillAccess } from './skill-access.js';
import { noSuchSkill } from './skill-file.js';
import type { SkillPacks } from './skill-packs.js';
import type { SkillList, SkillSource, SkillStore, SkillSummary } from './skills.js';

/** Saved skills win over packs. A pack shadows a provider skill only for bots that can use the pack. */
export class AvailableSkills implements SkillSource {
  readonly #saved: SkillStore;
  readonly #pulled: SkillSource;
  readonly #packs: SkillPacks;
  readonly #access: SkillAccess;

  constructor(saved: SkillStore, pulled: SkillSource, packs: SkillPacks, access: SkillAccess) {
    this.#saved = saved;
    this.#pulled = pulled;
    this.#packs = packs;
    this.#access = access;
  }

  packRevision(scope: Scope) {
    return this.#packs.revision(scope);
  }

  async installedRevision(scope: Scope): Promise<string | undefined> {
    const [bundle, pulled] = await Promise.all([this.#bundle(scope), this.#pulled.list(scope)]);
    const given = [...bundle, ...pulled.skills].map(({ slug, name, description }) => [slug, name, description]);
    return given.length > 0 ? hash('sha256', JSON.stringify(given)) : undefined;
  }

  async list(scope: Scope | typeof ALL_SCOPES = null): Promise<SkillList> {
    const [saved, pulled, installed, bundle] = await Promise.all([this.#saved.list(), this.#pulled.list(scope), this.#saved.hasObsidian(), this.#bundle(scope)]);
    const taken = new Set([...saved.skills.map(({ slug }) => slug), ...saved.broken.map(({ folder }) => folder)]);
    const skills = [...saved.skills, ...bundle.filter(({ slug }) => !taken.has(slug))];
    for (const skill of [...this.#packs.list(scope).skills, ...pulled.skills]) {
      if (taken.has(skill.slug) || (installed && obsidian.has(skill.slug))) continue;
      // The desktop filters this combined list per bot. Keep a provider fallback for
      // bots outside a restricted pack, even though they share the same slug.
      if (scope !== ALL_SCOPES || !skill.pack?.bots) taken.add(skill.slug);
      skills.push(skill);
    }
    return { skills, broken: saved.broken, ...(installed && { obsidian: true }) };
  }

  async load(slug: string, scope: Scope = null) {
    if (await this.#saved.has(slug)) return this.#saved.load(slug);
    if (await this.#isInBundle(slug, scope)) return obsidian.load(slug);
    return this.#packs.has(slug, scope) ? this.#packs.load(slug, scope) : this.#pulled.load(slug, scope);
  }

  async readFile(slug: string, file: string, limit: number, scope: Scope = null) {
    if (await this.#saved.has(slug)) return this.#saved.readFile(slug, file, limit);
    if (await this.#isInBundle(slug, scope)) return obsidian.readFile(slug, file, limit);
    if (this.#packs.has(slug, scope)) return this.#packs.readFile(slug, file, limit, scope);
    return this.#pulled.readFile(slug, file, limit, scope);
  }

  async #bundle(scope: Scope | typeof ALL_SCOPES): Promise<SkillSummary[]> {
    if (!(await this.#saved.hasObsidian())) return [];
    const allowed = this.#access.allowed('obsidian', scope);
    return (await obsidian.list()).skills.flatMap((skill) => {
      const limits = allowed(skill.slug);
      return limits ? [{ ...skill, ...limits }] : [];
    });
  }

  /** Refuses an Obsidian skill that is off, also when a provider has a copy of it. */
  async #isInBundle(slug: string, scope: Scope): Promise<boolean> {
    if (!obsidian.has(slug) || !(await this.#saved.hasObsidian())) return false;
    if (!this.#access.allowed('obsidian', scope)(slug)) throw noSuchSkill();
    return true;
  }
}
