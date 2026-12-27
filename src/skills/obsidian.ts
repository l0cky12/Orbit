import bundle from './obsidian.json' with { type: 'json' };
import { noSuchSkill, parseSkill, SkillError } from './skill-file.js';
import type { SkillSource } from './skills.js';

// One explicitly installed revision, including helper files. No user paths or runtime downloads.
const entries = new Map(Object.entries(bundle.skills).map(([slug, files]) => {
  const { 'SKILL.md': source, ...helpers } = files;
  const { name, description, instructions } = parseSkill(source);
  const summary = { slug, name, description, provider: 'Obsidian' };
  return [slug, { source, summary, instructions, helpers: new Map(Object.entries(helpers)) }];
}));

export const obsidian = {
  revision: bundle.revision,
  has: (slug: string) => entries.has(slug),
  async list() {
    return { skills: Array.from(entries.values(), (entry) => entry.summary), broken: [] };
  },
  async load(slug: string) {
    const entry = entries.get(slug);
    if (!entry) throw noSuchSkill();
    const { source, summary, instructions, helpers } = entry;
    return { source, skill: { ...summary, instructions, files: [...helpers.keys()] } };
  },
  async readFile(slug: string, file: string, limit: number) {
    const text = entries.get(slug)?.helpers.get(file);
    if (text === undefined) throw new SkillError('missing', `the skill ${slug} has no file ${file}`);
    const bytes = Buffer.from(text);
    return { bytes: bytes.subarray(0, limit), truncated: bytes.length > limit };
  },
} satisfies SkillSource & { revision: string; has(slug: string): boolean };
