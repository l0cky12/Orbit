import { z } from 'zod';

export const MAX_SKILL_BYTES = 24_576;

export const SkillSlug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase letters and digits, with single hyphens between them');

const skillText = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(1_024),
  instructions: z.string().trim().min(1),
};
export const SkillText = z.strictObject(skillText);
export const SkillDraft = z.strictObject({ slug: SkillSlug, ...skillText });
export type SkillText = z.infer<typeof SkillText>;
type SkillFile = SkillText & { otherFields: string };

type Field = { key: string; first: string; more: string[]; source: string };

const FRONTMATTER = /^---[ \t]*\n([\s\S]*?\n)??---[ \t]*(?:\n|$)/;
const FIELD = /^([\w-]+):(?:[ \t]+(.*))?$/;
const CONTINUES = /^(?:\s|#|-\s|$)/;

const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();

export class SkillError extends Error {
  readonly kind: 'invalid' | 'missing' | 'exists';
  constructor(kind: SkillError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

const invalid = (message: string) => new SkillError('invalid', message);

function readFields(frontmatter: string): Field[] {
  const fields: Field[] = [];
  for (const line of frontmatter.split('\n').slice(0, -1)) {
    const start = FIELD.exec(line);
    const current = fields.at(-1);
    if (start) {
      fields.push({ key: start[1] ?? '', first: (start[2] ?? '').trim(), more: [], source: `${line}\n` });
    } else if (CONTINUES.test(line)) {
      if (!current) continue;
      current.more.push(line.trim());
      current.source += `${line}\n`;
    } else {
      throw invalid(`the frontmatter of SKILL.md has a line that is not "key: value": ${line.slice(0, 80)}`);
    }
  }
  return fields;
}

function valueOf({ key, first, more }: Field): string {
  if (/^[>|][-+]?$/.test(first)) return more.join(' ');
  const text = [first, ...more].join(' ').trim();
  if (text.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(text);
    if (quoted) return (quoted[1] ?? '').replaceAll("''", "'");
  } else if (text.startsWith('"')) {
    const quoted = /^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(text);
    try {
      if (quoted) return z.string().parse(JSON.parse(quoted[1] ?? ''));
    } catch {
      throw invalid(`the ${key} in the frontmatter of SKILL.md has an escape that is not supported`);
    }
  } else {
    return text.replace(/(?:^|\s)#.*$/, '');
  }
  throw invalid(`the ${key} in the frontmatter of SKILL.md has a quote that does not close`);
}

export function parseSkill(source: string): SkillFile {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = FRONTMATTER.exec(text);
  if (!match) throw invalid('SKILL.md must start with frontmatter between two --- lines');
  const fields = readFields(match[1] ?? '');
  const read = (key: 'name' | 'description') => {
    const field = fields.find((candidate) => candidate.key === key);
    const value = skillText[key].safeParse(field ? oneLine(valueOf(field)) : '');
    if (value.success) return value.data;
    throw invalid(value.error.issues[0]?.code === 'too_big' ? `the ${key} in the frontmatter of SKILL.md is too long` : `the frontmatter of SKILL.md needs a ${key}`);
  };
  return {
    name: read('name'),
    description: read('description'),
    instructions: text.slice(match[0].length).trim(),
    otherFields: fields.flatMap(({ key, source: lines }) => (key === 'name' || key === 'description' ? [] : [lines])).join(''),
  };
}

export function composeSkill({ name, description, instructions }: SkillText, otherFields = ''): string {
  const content = `---\nname: ${JSON.stringify(oneLine(name))}\ndescription: ${JSON.stringify(oneLine(description))}\n${otherFields}---\n\n${instructions.trim()}\n`;
  if (Buffer.byteLength(content) > MAX_SKILL_BYTES) throw invalid(`the skill is too large: SKILL.md can have at most ${MAX_SKILL_BYTES} bytes`);
  return content;
}
