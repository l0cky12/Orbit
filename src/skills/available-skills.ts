import { obsidian } from './obsidian.js';
import type { SkillList, SkillSource, SkillStore } from './skills.js';

/** The skills every Bot can use: the saved ones, then installed bundles, then approved provider skills. */
export class AvailableSkills implements SkillSource {
  readonly #saved: SkillStore;
  readonly #pulled: SkillSource;

  constructor(saved: SkillStore, pulled: SkillSource) {
    this.#saved = saved;
    this.#pulled = pulled;
  }

  async list(): Promise<SkillList> {
    const [saved, pulled, installed] = await Promise.all([this.#saved.list(), this.#pulled.list(), this.#saved.hasObsidian()]);
    const taken = new Set([...saved.skills.map(({ slug }) => slug), ...saved.broken.map(({ folder }) => folder)]);
    const skills = [...saved.skills];
    for (const skill of [...(installed ? (await obsidian.list()).skills : []), ...pulled.skills]) {
      if (!taken.has(skill.slug)) skills.push(skill);
      taken.add(skill.slug);
    }
    return { skills, broken: saved.broken, ...(installed && { obsidian: true }) };
  }

  async load(slug: string) {
    return (await this.#ownerOf(slug)).load(slug);
  }

  async readFile(slug: string, file: string, limit: number) {
    return (await this.#ownerOf(slug)).readFile(slug, file, limit);
  }

  async #ownerOf(slug: string): Promise<SkillSource> {
    if (await this.#saved.has(slug)) return this.#saved;
    return obsidian.has(slug) && await this.#saved.hasObsidian() ? obsidian : this.#pulled;
  }
}
