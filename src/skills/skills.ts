import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage } from '../logger.js';
import { cut } from '../output.js';
import type { ALL_SCOPES, Scope } from '../memory.js';
import type { Secrets } from '../secrets.js';
import { Workspace } from '../workspace.js';
import { obsidian } from './obsidian.js';
import { checkFolderName, composeSkill, MAX_SKILL_BYTES, noSuchSkill, parseSkill, SkillError, SkillSlug, type SkillText } from './skill-file.js';
import { isMissing, SKILL_FILE, SkillFolder } from './skill-folder.js';

const MAX_CATALOG_BYTES = 8_000;
const MAX_CATALOG_DESCRIPTION_BYTES = 300;
const MAX_SUMMARY_BYTES = 90;

/** `provider` names the program a skill comes from. A skill the user saved in agentd has none. `bots` names the only Bots that may use a provider or Obsidian skill. `summary` is a few words for a list that has no room for the description. */
export type SkillSummary = { slug: string; name: string; description: string; summary?: string; provider?: string; bots?: string[]; pack?: { repository: string; id: string; bots: string[] | null } };
export type BrokenSkill = { folder: string; problem: string };
export type SkillList = { obsidian?: boolean; skills: SkillSummary[]; broken: BrokenSkill[] };
export type Skill = SkillSummary & { instructions: string; files: string[] };

export type SkillSource = {
  packRevision?(scope: Scope): string | undefined;
  /** Changes when the reader gets or loses a skill of a provider or of Obsidian. Undefined without any. */
  installedRevision?(scope: Scope): Promise<string | undefined>;
  list(scope?: Scope | typeof ALL_SCOPES): Promise<SkillList>;
  load(slug: string, scope?: Scope): Promise<{ skill: Skill; source: string }>;
  readFile(slug: string, file: string, limit: number, scope?: Scope): Promise<{ bytes: Buffer; truncated: boolean; pack?: boolean }>;
};

export const shorten = (description: string) => cut(description, MAX_SUMMARY_BYTES, '…');

/** The user installed it for another program. They saved, connected or downloaded every other skill for Skydocked. */
const isInstalledElsewhere = ({ provider, pack }: SkillSummary) => provider !== undefined && provider !== 'Obsidian' && !pack;

const renderSkill = ({ slug, name, description, provider }: SkillSummary) => `- ${slug} (${name}${provider === undefined ? '' : `, from ${provider}`}): ${description}`;

export function renderSkills({ skills, broken }: SkillList): string {
  if (skills.length + broken.length === 0) return 'No skills are saved.';
  return [...skills.map(renderSkill), ...broken.map(({ folder, problem }) => `- ${JSON.stringify(folder)} cannot be used: ${problem}`)].join('\n');
}

export const NO_SKILLS = 'No skills are saved.';

export async function renderCatalog(source: SkillSource, scope: Scope = null, { installed = true } = {}): Promise<string> {
  let skills: SkillSummary[];
  try {
    ({ skills } = await source.list(scope));
  } catch {
    return 'The skills cannot be read right now.';
  }
  if (!installed) skills = skills.filter((skill) => !isInstalledElsewhere(skill));
  if (skills.length === 0) return NO_SKILLS;
  const described = skills.map((skill) => renderSkill({ ...skill, description: cut(skill.description, MAX_CATALOG_DESCRIPTION_BYTES, '…') }));
  if (sizeOf(described) <= MAX_CATALOG_BYTES) return described.join('\n');
  return shortCatalog(skills);
}

const sizeOf = (lines: string[]) => lines.reduce((size, line) => size + Buffer.byteLength(line) + 1, 0);

/** Tells every Bot at least the name of each skill, because a Bot hardly ever asks for the ones it is not told about. */
function shortCatalog(skills: SkillSummary[]): string {
  const nameSize = ({ slug }: SkillSummary) => Buffer.byteLength(slug) + 2;
  const byNameOnly = (count: number, names: string) => `${count} more, by name only: ${names}. Call skill_list to see what they do.`;
  const limit = MAX_CATALOG_BYTES - Buffer.byteLength(byNameOnly(skills.length, ''));
  const lines: string[] = [];
  let room = limit - skills.reduce((size, skill) => size + nameSize(skill), 0);
  for (const skill of skills) {
    const line = renderSkill({ ...skill, description: skill.summary ?? shorten(skill.description) });
    room -= sizeOf([line]) - nameSize(skill);
    if (room < 0) break;
    lines.push(line);
  }
  const rest = skills.slice(lines.length).map(({ slug }) => slug);
  if (rest.length === 0) return lines.join('\n');
  return [...lines, byNameOnly(rest.length, cut(rest.join(', '), limit - sizeOf(lines), '…'))].join('\n');
}

export class SkillStore implements SkillSource {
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
        checkFolderName(folder);
        const { name, description } = parseSkill(await this.#source(folder));
        list.skills.push({ slug: folder, name, description });
      } catch (error) {
        list.broken.push({ folder, problem: errorMessage(error) });
      }
    }
    return list;
  }

  async load(slug: string): Promise<{ skill: Skill; source: string }> {
    await this.#mustExist(slug);
    const source = await this.#source(slug);
    const { name, description, instructions } = parseSkill(source);
    return { skill: { slug, name, description, instructions, files: await this.#folder(slug).files() }, source };
  }

  async readFile(slug: string, file: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    await this.#mustExist(slug);
    return this.#folder(slug).read(file, limit);
  }

  async hasObsidian(): Promise<boolean> {
    try {
      const { bytes, truncated } = await this.#directory.read('.obsidian-bundle', 64);
      return !truncated && bytes.toString() === obsidian.revision;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async setObsidian(installed: boolean): Promise<void> {
    return this.#inTurn(async () => {
      if (installed === await this.hasObsidian()) return;
      if (installed) {
        const conflict = (await this.#folders()).find(obsidian.has);
        if (conflict) throw new SkillError('exists', `Rename your existing ${conflict} skill before installing Obsidian.`);
      }
      // Workspace.write commits the whole selection with one atomic rename.
      await this.#directory.write('.obsidian-bundle', installed ? obsidian.revision : '');
    });
  }

  async has(slug: string): Promise<boolean> {
    return SkillSlug.safeParse(slug).success && (await this.#folders()).includes(slug);
  }

  async save(slug: string, text: SkillText, options: { mustBeNew?: boolean } = {}): Promise<Skill> {
    SkillSlug.parse(slug);
    return this.#inTurn(async () => {
      const exists = await this.has(slug);
      if (exists && options.mustBeNew) throw new SkillError('exists', `there is already a skill named ${slug}`);
      const clean = { name: this.#clean(text.name), description: this.#clean(text.description), instructions: this.#clean(text.instructions) };
      const content = composeSkill(clean, exists ? await this.#otherFields(slug) : '');
      this.#createRoot();
      await this.#directory.write(this.#folder(slug).inside(SKILL_FILE), content);
      return (await this.load(slug)).skill;
    });
  }

  async remove(slug: string): Promise<boolean> {
    return this.#inTurn(async () => {
      if (!(await this.has(slug))) return false;
      await this.#directory.remove(this.#folder(slug).inside('.'));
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

  async #mustExist(slug: string): Promise<void> {
    if (!(await this.has(slug))) throw noSuchSkill();
  }

  #folder(slug: string): SkillFolder {
    return new SkillFolder(this.#directory, join(this.#directory.root, slug), slug);
  }

  async #source(slug: string): Promise<string> {
    return this.#clean(await this.#folder(slug).source(MAX_SKILL_BYTES));
  }

  async #otherFields(slug: string): Promise<string> {
    try {
      return parseSkill(await this.#source(slug)).otherFields;
    } catch (error) {
      if (error instanceof SkillError) return '';
      throw error;
    }
  }
}
