import { hash } from 'node:crypto';
import { it } from 'vitest';
import { checkedSource } from '../src/skills/market-catalog.js';
import { parseInstalledSkill } from '../src/skills/skill-file.js';

it.for(['>-', '|'])('keeps indented hash text and excludes editor notes from a %s description', (style, { expect }) => {
  const source = `---\nname: Notes\ndescription: ${style}\n  Save notes\n  # Important\n# Editor note\n---\nWrite a note.\n`;
  const description = 'Save notes # Important';
  expect(parseInstalledSkill(source, 'notes').description).toBe(description);
  expect(checkedSource(source, { id: 'notes', name: 'Notes', description, sha256: hash('sha256', source) })).toBe(source);
});
