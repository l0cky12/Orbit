import { join, posix } from 'node:path';
import { isInside } from '../config.js';
import { hasCode, type Workspace } from '../workspace.js';
import { SkillError } from './skill-file.js';

export const SKILL_FILE = 'SKILL.md';
const MAX_LISTED_FILES = 50;
const MAX_FILE_DEPTH = 3;

export const isMissing = (error: unknown) => hasCode(error, 'ENOENT') || (error instanceof Error && hasCode(error.cause, 'ENOENT'));

export class SkillFolder {
  readonly #workspace: Workspace;
  readonly #path: string;
  readonly #slug: string;

  constructor(workspace: Workspace, path: string, slug: string) {
    this.#workspace = workspace;
    this.#path = path;
    this.#slug = slug;
  }

  inside(file: string): string {
    if (!this.#owns(file)) throw new SkillError('invalid', `${file} leads out of the skill ${this.#slug}`);
    return join(this.#path, file);
  }

  async source(limit: number): Promise<string> {
    try {
      const { bytes, truncated } = await this.#workspace.read(this.inside(SKILL_FILE), limit);
      if (truncated) throw new SkillError('invalid', `SKILL.md is larger than ${limit} bytes`);
      return bytes.toString('utf8');
    } catch (error) {
      throw isMissing(error) ? new SkillError('invalid', 'the folder has no SKILL.md') : error;
    }
  }

  async read(file: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    const path = this.inside(file);
    try {
      return await this.#workspace.read(path, limit);
    } catch (error) {
      throw isMissing(error) ? new SkillError('missing', `the skill ${this.#slug} has no file ${file}`) : error;
    }
  }

  async files(): Promise<string[]> {
    const found: string[] = [];
    const walk = async (folder: string, depth: number) => {
      for (const entry of await this.#workspace.list(join(this.#path, folder))) {
        const file = posix.join(folder, entry);
        if (found.length >= MAX_LISTED_FILES) return;
        if (entry.startsWith('.') || file === SKILL_FILE) continue;
        if (!entry.endsWith('/')) {
          if (this.#owns(file)) found.push(file);
        } else if (depth < MAX_FILE_DEPTH) {
          await walk(file, depth + 1);
        }
      }
    };
    await walk('', 1);
    return found;
  }

  #owns(file: string): boolean {
    const path = join(this.#path, file);
    try {
      return isInside(this.#path, path) && this.#workspace.resolve(path) === path;
    } catch {
      return false;
    }
  }
}
