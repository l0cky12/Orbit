import type { SkillList, SkillSource, SkillStore } from './skills.js';

/** The skills every Bot can use: the saved ones, then the approved ones of the providers. A saved skill hides a provider skill with the same slug. */
export class AvailableSkills implements SkillSource {
  readonly #saved: SkillStore;
  readonly #pulled: SkillSource;

  constructor(saved: SkillStore, pulled: SkillSource) {
    this.#saved = saved;
    this.#pulled = pulled;
  }

  async list(): Promise<SkillList> {
    const [saved, pulled] = await Promise.all([this.#saved.list(), this.#pulled.list()]);
    const taken = new Set([...saved.skills.map(({ slug }) => slug), ...saved.broken.map(({ folder }) => folder)]);
    return { skills: [...saved.skills, ...pulled.skills.filter(({ slug }) => !taken.has(slug))], broken: saved.broken };
  }

  async load(slug: string) {
    return (await this.#ownerOf(slug)).load(slug);
  }

  async readFile(slug: string, file: string, limit: number) {
    return (await this.#ownerOf(slug)).readFile(slug, file, limit);
  }

  async #ownerOf(slug: string): Promise<SkillSource> {
    return (await this.#saved.has(slug)) ? this.#saved : this.#pulled;
  }
}
