import { expect, test } from 'vitest';
import type { Skill } from '../src/api/schema';
import { draftOf, findSkills, folderOf, isChanged, isComplete, readInstructions, saveDraft, slugOf } from '../src/lib/skills';

const skill = (slug: string, name: string, description: string, instructions = ''): Skill => ({ slug, name, description, instructions, files: [] });
const report = skill('weekly-report', 'Weekly report', 'Write the update for Friday', 'List what shipped.');
const release = skill('ship-it', 'Release', 'Publish a version', 'Write the notes, then tag.');
const notes = skill('notes', 'Meeting notes', 'Sum up a call');
const all = [release, report, notes];
const slugs = (found: { slug: string }[]) => found.map(({ slug }) => slug);

test('a search looks at the name, then the description, then the instructions', () => {
  const instructions = new Map(all.map((one) => [one.slug, one.instructions]));
  expect(slugs(findSkills(all, '  '))).toEqual(['ship-it', 'weekly-report', 'notes']);
  expect(slugs(findSkills(all, 'REPORT weekly'))).toEqual(['weekly-report']);
  expect(slugs(findSkills(all, 'ship', instructions))).toEqual(['ship-it', 'weekly-report']);
  expect(slugs(findSkills(all, 'write', instructions))).toEqual(['weekly-report', 'ship-it']);
  expect(slugs(findSkills(all, 'notes', instructions))).toEqual(['notes', 'ship-it']);
  expect(slugs(findSkills(all, 'release tag', instructions))).toEqual(['ship-it']);
  expect(slugs(findSkills(all, 'release friday', instructions))).toEqual([]);
});

test('a search without the instructions still finds names and descriptions', () => {
  expect(slugs(findSkills(all, 'write'))).toEqual(['weekly-report']);
});

test('reads the instructions a few at a time and leaves out what cannot be read', async () => {
  const many = Array.from({ length: 10 }, (_, index) => skill(`s${index}`, `S${index}`, 'd', `text ${index}`));
  let open = 0;
  let most = 0;
  const read = async (slug: string) => {
    most = Math.max(most, (open += 1));
    await new Promise((resolve) => setTimeout(resolve, 1));
    open -= 1;
    if (slug === 's3') throw new Error('gone');
    return many.find((one) => one.slug === slug)!;
  };
  const found = await readInstructions(read, many);
  expect(most).toBe(4);
  expect(found.size).toBe(9);
  expect(found.has('s3')).toBe(false);
  expect(found.get('s9')).toBe('text 9');
});

test('a skill that cannot be read again keeps the text from before', async () => {
  const read = async (slug: string) => {
    if (slug === 'notes') throw new Error('offline');
    return { ...report, instructions: 'new' };
  };
  const known = new Map([['notes', 'old notes'], ['weekly-report', 'old report']]);
  expect(await readInstructions(read, [notes, report], known)).toEqual(new Map([['notes', 'old notes'], ['weekly-report', 'new']]));
});

test('the folder follows the name until you type one', () => {
  expect(slugOf('  Crème brûlée: v2!  ')).toBe('creme-brulee-v2');
  expect(slugOf('日本')).toBe('');
  expect(slugOf(`${'a'.repeat(63)} b`)).toBe('a'.repeat(63));
  const draft = { ...draftOf(null), name: 'Weekly report' };
  expect(folderOf(draft)).toBe('weekly-report');
  expect(folderOf({ ...draft, folder: '' })).toBe('');
  expect(folderOf({ ...draft, folder: 'friday' })).toBe('friday');
});

test('a draft can be saved when every field has text', () => {
  const draft = { ...draftOf(null), name: 'Report', description: 'Friday', instructions: 'List it' };
  expect(isComplete(draft)).toBe(true);
  expect(isComplete({ ...draft, instructions: ' \n' })).toBe(false);
  expect(isComplete({ ...draft, folder: '' })).toBe(false);
  expect(isComplete({ ...draft, name: '日本' })).toBe(false);
});

test('a draft knows if it has changes to lose', () => {
  expect(isChanged(draftOf(null), null)).toBe(false);
  expect(isChanged({ ...draftOf(null), folder: 'x' }, null)).toBe(true);
  expect(isChanged(draftOf(report), report)).toBe(false);
  expect(isChanged({ ...draftOf(report), instructions: 'Other' }, report)).toBe(true);
});

test('a new skill is created, and a known one is saved in its own folder', async () => {
  const sent: unknown[] = [];
  const client = {
    createSkill: async (body: unknown) => (sent.push(['create', body]), report),
    saveSkill: async (slug: string, body: unknown) => (sent.push(['save', slug, body]), report),
  };
  await saveDraft(client, { name: ' Weekly report ', description: 'Friday', instructions: 'List it\n', folder: null }, null);
  await saveDraft(client, { ...draftOf(report), name: 'Renamed' }, report);
  expect(sent).toEqual([
    ['create', { slug: 'weekly-report', name: 'Weekly report', description: 'Friday', instructions: 'List it' }],
    ['save', 'weekly-report', { name: 'Renamed', description: report.description, instructions: report.instructions }],
  ]);
});
