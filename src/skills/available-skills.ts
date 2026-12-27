import { ALL_SCOPES, type Scope } from '../memory.js';
import { obsidian } from './obsidian.js';
import { noSuchSkill } from './skill-file.js';
import type { SkillPacks } from './skill-packs.js';
import type { SkillList, SkillSource, SkillStore } from './skills.js';

/** Saved skills win over packs. A pack shadows a provider skill only for bots that can use the pack. */
export class AvailableSkills implements SkillSource {
  readonly #saved: SkillStore;
  readonly #pulled: SkillSource;
  readonly #packs: SkillPacks;

  constructor(saved: SkillStore, pulled: SkillSource, packs: SkillPacks) {
    this.#saved = saved;
    this.#pulled = pulled;
    this.#packs = packs;
  }

  packRevision(scope: Scope) {
    return this.#packs.revision(scope);
  }

  async list(scope: Scope | typeof ALL_SCOPES = null): Promise<SkillList> {
    const [saved, pulled, installed] = await Promise.all([this.#saved.list(), this.#pulled.list(), this.#saved.hasObsidian()]);
    const taken = new Set([...saved.skills.map(({ slug }) => slug), ...saved.broken.map(({ folder }) => folder)]);
    const skills = [...saved.skills];
    const bundle = installed ? (await obsidian.list()).skills : [];
    const candidates: SkillList['skills'] = [...bundle, ...this.#packs.list(scope).skills, ...pulled.skills];
    for (const skill of candidates) {
      if (taken.has(skill.slug)) continue;
      // The desktop filters this combined list per bot. Keep a provider fallback for
      // bots outside a restricted pack, even though they share the same slug.
      if (scope !== ALL_SCOPES || !skill.pack?.bots) taken.add(skill.slug);
      skills.push(skill);
    }
    return { skills, broken: saved.broken, ...(installed && { obsidian: true }) };
  }

  async load(slug: string, scope: Scope = null) {
    if (await this.#saved.has(slug)) return this.#saved.load(slug);
    if (obsidian.has(slug) && await this.#saved.hasObsidian()) return obsidian.load(slug);
    return this.#packs.has(slug, scope) ? this.#packs.load(slug, scope) : this.#pulled.load(slug);
  }

  async readFile(slug: string, file: string, limit: number, scope: Scope = null) {
    if (await this.#saved.has(slug)) return this.#saved.readFile(slug, file, limit);
    if (obsidian.has(slug) && await this.#saved.hasObsidian()) return obsidian.readFile(slug, file, limit);
    if (this.#packs.has(slug, scope)) throw noSuchSkill();
    return this.#pulled.readFile(slug, file, limit);
  }
}
