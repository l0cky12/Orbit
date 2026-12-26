import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { errorMessage } from '../logger.js';
import { Workspace } from '../workspace.js';
import { checkFolderName, parseInstalledSkill, SkillError, type SkillText } from './skill-file.js';
import { isMissing, SKILL_FILE, SkillFolder } from './skill-folder.js';
import type { BrokenSkill } from './skills.js';

const MAX_SKILL_FILE_BYTES = 131_072;
const MAX_HELPER_BYTES = 1_048_576;

/** A skill as a provider has it now. `id` changes when its text or one of its helper files changes. */
export type ProviderSkill = SkillText & {
  id: string;
  slug: string;
  folder: string;
  source: string;
  files: string[];
  readFile(file: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }>;
};

type Installed = { skills: ProviderSkill[]; broken: BrokenSkill[] };

export type ProviderSkills = {
  readonly name: string;
  list(): Promise<Installed>;
};

const inHome = (folder: string) => join(homedir(), folder);
export const claudeFolder = () => join(process.env.CLAUDE_CONFIG_DIR || inHome('.claude'), 'skills');
export const codexFolder = () => join(process.env.CODEX_HOME || inHome('.codex'), 'skills');
export const grokFolder = () => join(process.env.GROK_HOME || inHome('.grok'), 'skills');
export const openCodeFolder = () => join(process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || inHome('.config'), 'opencode'), 'skills');
/** The folder that Codex, Grok and OpenCode share. */
export const agentsFolder = () => inHome('.agents/skills');

const digest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

async function skillsIn(root: string): Promise<string[]> {
  try {
    const names = await readdir(root);
    return names.filter((name) => !name.startsWith('.') && existsSync(join(root, name, SKILL_FILE))).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function digestsOfHelpers(folder: SkillFolder): Promise<Map<string, string>> {
  const digests = new Map<string, string>();
  for (const file of await folder.files()) {
    const { bytes, truncated } = await folder.read(file, MAX_HELPER_BYTES);
    if (!truncated) digests.set(file, digest(bytes));
  }
  return digests;
}

/** Skill managers link skills in from elsewhere, so each skill is confined to the folder its link leads to. */
async function read(root: string, slug: string): Promise<ProviderSkill | null> {
  checkFolderName(slug);
  const workspace = new Workspace(join(root, slug));
  const folder = new SkillFolder(workspace, workspace.root, slug);
  const source = await folder.source(MAX_SKILL_FILE_BYTES);
  const { isForUserOnly, ...text } = parseInstalledSkill(source, slug);
  if (isForUserOnly) return null;
  const helpers = await digestsOfHelpers(folder);
  return {
    ...text,
    id: digest(JSON.stringify([slug, source, ...helpers])),
    slug,
    folder: workspace.root,
    source,
    files: [...helpers.keys()],
    async readFile(file, limit) {
      const expected = helpers.get(file);
      if (expected === undefined) throw new SkillError('missing', `the skill ${slug} has no file ${file}`);
      const { bytes, truncated } = await folder.read(file, MAX_HELPER_BYTES);
      if (truncated || digest(bytes) !== expected) throw new SkillError('missing', `a helper file has changed since agentd read the skill ${slug}. The user must refresh the skills and approve it again.`);
      return { bytes: bytes.subarray(0, limit), truncated: bytes.length > limit };
    },
  };
}

async function readAll(root: string): Promise<Installed> {
  const skills: ProviderSkill[] = [];
  const broken: BrokenSkill[] = [];
  for (const slug of await skillsIn(root)) {
    try {
      const skill = await read(root, slug);
      if (skill) skills.push(skill);
    } catch (error) {
      broken.push({ folder: join(root, slug), problem: errorMessage(error) });
    }
  }
  return { skills, broken };
}

const underWay = new Map<string, Promise<Installed>>();

/** Several programs read the same folders, so lists that run at the same time share one read of each. */
function installedIn(root: string): Promise<Installed> {
  const shared = underWay.get(root);
  if (shared) return shared;
  const reading = readAll(root)
    .catch((error: unknown) => ({ skills: [], broken: [{ folder: root, problem: errorMessage(error) }] }))
    .finally(() => underWay.delete(root));
  underWay.set(root, reading);
  return reading;
}

/** The skills in the folders that a program reads for every project, without those that only the user may start. */
export const installedSkills = (name: string, ...folders: (() => string)[]): ProviderSkills => ({
  name,
  async list() {
    const read = await Promise.all(folders.map((folder) => installedIn(folder())));
    return { skills: read.flatMap(({ skills }) => skills), broken: read.flatMap(({ broken }) => broken) };
  },
});
