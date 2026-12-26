import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isInside } from '../config.js';
import { errorMessage } from '../logger.js';
import { cut } from '../output.js';
import type { Secrets } from '../secrets.js';
import { hasCode, Workspace } from '../workspace.js';
import { composeSkill, MAX_SKILL_BYTES, parseSkill, SkillError, SkillSlug, type SkillText } from './skill-file.js';

const SKILL_FILE = 'SKILL.md';
const MAX_CATALOG_BYTES = 8_000;
const MAX_CATALOG_DESCRIPTION_BYTES = 300;
const MAX_LISTED_FILES = 50;
const MAX_FILE_DEPTH = 3;

export type SkillSummary = { slug: string; name: string; description: string };
export type BrokenSkill = { folder: string; problem: string };
export type SkillList = { skills: SkillSummary[]; broken: BrokenSkill[] };
export type Skill = SkillSummary & { instructions: string; files: string[] };

const isMissing = (error: unknown) => hasCode(error, 'ENOENT') || (error instanceof Error && hasCode(error.cause, 'ENOENT'));

const renderSkill = ({ slug, name, description }: SkillSummary) => `- ${slug} (${name}): ${description}`;

export function renderSkills({ skills, broken }: SkillList): string {
  if (skills.length + broken.length === 0) return 'No skills are saved.';
  return [...skills.map(renderSkill), ...broken.map(({ folder, problem }) => `- ${JSON.stringify(folder)} cannot be used: ${problem}`)].join('\n');
}

export const NO_SKILLS = 'No skills are saved.';

export class SkillStore {
  readonly #root: string;
  readonly #secrets: Secrets;
  readonly #directory: Workspace;
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(home: string, secrets: Secrets) {
    this.#root = join(home, 'skills');
    this.#secrets = secrets;
    this.#createRoot();
    if (!lstatSync(this.#root).isDirectory()) throw new Error(`${this.#root} must be a directory, not a symbolic link`);
    this.#directory = new Workspace(this.#root);
  }

  async list(): Promise<SkillList> {
    const list: SkillList = { skills: [], broken: [] };
    for (const folder of await this.#folders()) {
      try {
        if (!SkillSlug.safeParse(folder).success) throw new SkillError('invalid', 'the folder name must be lowercase letters and digits, with single hyphens between them');
        const { name, description } = parseSkill(await this.#source(folder));
        list.skills.push({ slug: folder, name, description });
      } catch (error) {
        list.broken.push({ folder, problem: errorMessage(error) });
      }
    }
    return list;
  }

  async catalog(): Promise<string> {
    let skills: SkillSummary[];
    try {
      ({ skills } = await this.list());
    } catch {
      return 'The skills cannot be read right now.';
    }
    if (skills.length === 0) return NO_SKILLS;
    const lines: string[] = [];
    let size = 0;
    for (const skill of skills) {
      const line = renderSkill({ ...skill, description: cut(skill.description, MAX_CATALOG_DESCRIPTION_BYTES, '…') });
      size += Buffer.byteLength(line) + 1;
      if (size > MAX_CATALOG_BYTES) break;
      lines.push(line);
    }
    const left = skills.length - lines.length;
    return [...lines, ...(left > 0 ? [`${left} more: call skill_list to see them.`] : [])].join('\n');
  }

  async load(slug: string): Promise<{ skill: Skill; source: string }> {
    const source = await this.#source(await this.#existing(slug));
    const { name, description, instructions } = parseSkill(source);
    return { skill: { slug, name, description, instructions, files: await this.#files(slug) }, source };
  }

  async readFile(slug: string, file: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    const path = this.#inside(await this.#existing(slug), file);
    try {
      return await this.#directory.read(path, limit);
    } catch (error) {
      throw isMissing(error) ? new SkillError('missing', `the skill ${slug} has no file ${file}`) : error;
    }
  }

  async save(slug: string, text: SkillText, options: { mustBeNew?: boolean } = {}): Promise<Skill> {
    SkillSlug.parse(slug);
    return this.#inTurn(async () => {
      const exists = (await this.#folders()).includes(slug);
      if (exists && options.mustBeNew) throw new SkillError('exists', `there is already a skill named ${slug}`);
      const clean = { name: this.#clean(text.name), description: this.#clean(text.description), instructions: this.#clean(text.instructions) };
      const content = composeSkill(clean, exists ? await this.#otherFields(slug) : '');
      this.#createRoot();
      await this.#directory.write(this.#inside(slug, SKILL_FILE), content);
      return (await this.load(slug)).skill;
    });
  }

  async remove(slug: string): Promise<boolean> {
    if (!SkillSlug.safeParse(slug).success) return false;
    return this.#inTurn(async () => {
      if (!(await this.#folders()).includes(slug)) return false;
      await this.#directory.remove(this.#inside(slug, '.'));
      return true;
    });
  }

  #createRoot(): void {
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#lastChange.then(work);
    this.#lastChange = result.catch(() => {});
    return result;
  }

  #clean(text: string): string {
    return this.#secrets.redact(text).replace(/\[redacted:(\w+)\]/g, (mark, name: string) => (this.#secrets.names.includes(name) ? `{{secret:${name}}}` : mark));
  }

  async #folders(): Promise<string[]> {
    try {
      const entries = await this.#directory.list('.');
      return entries.filter((entry) => entry.endsWith('/') && !entry.startsWith('.')).map((entry) => entry.slice(0, -1));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async #existing(slug: string): Promise<string> {
    if (!SkillSlug.safeParse(slug).success || !(await this.#folders()).includes(slug)) throw new SkillError('missing', 'there is no such skill');
    return slug;
  }

  #owns(slug: string, file: string): boolean {
    const folder = join(this.#root, slug);
    const path = join(folder, file);
    try {
      return isInside(folder, path) && this.#directory.resolve(path) === path;
    } catch {
      return false;
    }
  }

  #inside(slug: string, file: string): string {
    if (!this.#owns(slug, file)) throw new SkillError('invalid', `${file} leads out of the skill ${slug}`);
    return join(this.#root, slug, file);
  }

  async #source(slug: string): Promise<string> {
    try {
      const { bytes, truncated } = await this.#directory.read(this.#inside(slug, SKILL_FILE), MAX_SKILL_BYTES);
      if (truncated) throw new SkillError('invalid', `SKILL.md is larger than ${MAX_SKILL_BYTES} bytes`);
      return this.#clean(bytes.toString('utf8'));
    } catch (error) {
      throw isMissing(error) ? new SkillError('invalid', 'the folder has no SKILL.md') : error;
    }
  }

  async #otherFields(slug: string): Promise<string> {
    try {
      return parseSkill(await this.#source(slug)).otherFields;
    } catch (error) {
      if (error instanceof SkillError) return '';
      throw error;
    }
  }

  async #files(slug: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (folder: string, depth: number) => {
      for (const entry of await this.#directory.list(join(slug, folder))) {
        const file = join(folder, entry);
        if (found.length >= MAX_LISTED_FILES) return;
        if (entry.startsWith('.') || file === SKILL_FILE) continue;
        if (!entry.endsWith('/')) {
          if (this.#owns(slug, file)) found.push(file);
        } else if (depth < MAX_FILE_DEPTH) {
          await walk(file, depth + 1);
        }
      }
    };
    await walk('', 1);
    return found;
  }
}
