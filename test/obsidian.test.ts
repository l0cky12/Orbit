import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import bundle from '../src/skills/obsidian.json' with { type: 'json' };
import { obsidian } from '../src/skills/obsidian.js';
import type { Skill, SkillList } from '../src/skills/skills.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const path = '/v1/skill-bundles/obsidian';
const slugs = ['defuddle', 'json-canvas', 'knap', 'obsidian-bases', 'obsidian-cli', 'obsidian-headless', 'obsidian-markdown'];

it('installs the pinned bundle once, persists across restart and makes it usable through Bot tools', async ({ expect }) => {
  const home = makeHome();
  const first = await startInProcess(home);
  const install = () => first.api.call('PUT', path, { installed: true });
  await expect(first.api.call('GET', '/v1/skills/obsidian-markdown')).rejects.toThrow();
  await Promise.all([install(), install()]);
  await first.daemon.stop();
  const { api } = await startInProcess(home);
  const list = await api.call<SkillList>('GET', '/v1/skills');
  expect(list.obsidian).toBe(true);
  expect(list.skills.map(({ slug }) => slug)).toEqual(slugs);
  for (const slug of slugs) {
    const skill = await api.call<Skill>('GET', '/v1/skills/' + slug);
    expect(skill.provider).toBe('Obsidian');
    expect(skill.instructions.length).toBeGreaterThan(100);
  }
  const session = await Session.create(api);
  await session.send([call('skill_list', {}), call('skill_load', { slug: 'obsidian-markdown' }),
    call('skill_load', { slug: 'obsidian-markdown', file: 'references/CALLOUTS.md' })].join('\n'));
  const [catalog, markdown, helper] = await session.results();
  expect(catalog?.output).toContain('obsidian-markdown');
  expect(markdown?.output).toContain('[[Note]]');
  expect(helper?.output).toContain('> [!note]');
  await api.call('PUT', path, { installed: false });
  expect((await api.call<SkillList>('GET', '/v1/skills')).skills).toEqual([]);
  await expect(api.call('GET', '/v1/skills/obsidian-markdown')).rejects.toThrow();
  await api.call('PUT', path, { installed: true });
  expect((await api.call<SkillList>('GET', '/v1/skills')).skills).toHaveLength(7);
});

it('leaves a conflicting user skill intact, ignores incomplete state and allows retry', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const marker = join(home.path, 'skills', '.obsidian-bundle');
  writeFileSync(marker, bundle.revision.slice(0, 10));
  const user = { name: 'Notes', description: 'Personal notes', instructions: 'Keep these edits' };
  await api.call('POST', '/v1/skills', { slug: 'knap', ...user });
  await expect(api.call('PUT', path, { installed: true })).rejects.toThrow(/knap/);
  expect((await api.call<SkillList>('GET', '/v1/skills')).skills).toHaveLength(1);
  expect(await api.call('GET', '/v1/skills/knap')).toMatchObject(user);
  await api.call('DELETE', '/v1/skills/knap');
  await api.call('PUT', path, { installed: true });
  expect(readFileSync(marker, 'utf8')).toBe(bundle.revision);
  await api.call('PUT', '/v1/skills/knap', user);
  await api.call('PUT', path, { installed: false });
  expect(await api.call('GET', '/v1/skills/knap')).toMatchObject(user);
});

it('loads every reference byte for byte and only exposes declared files', async ({ expect }) => {
  let references = 0;
  for (const [slug, files] of Object.entries(bundle.skills)) {
    const { skill, source } = await obsidian.load(slug);
    expect(source).toBe(files['SKILL.md']);
    for (const file of skill.files) {
      const { bytes, truncated } = await obsidian.readFile(slug, file, 32_768);
      expect(truncated).toBe(false);
      expect(bytes.toString()).toBe(Reflect.get(files, file));
      references++;
    }
  }
  expect(references).toBe(5);
  await expect(obsidian.readFile('knap', '../SKILL.md', 10)).rejects.toThrow();
  expect(await obsidian.readFile('obsidian-markdown', 'references/CALLOUTS.md', 1)).toEqual({ bytes: Buffer.from('#'), truncated: true });
});

it('gives Bots availability checks and recovery steps for optional commands at point of use', async ({ expect }) => {
  for (const [slug, check, remedy] of [
    ['obsidian-cli', 'obsidian help', 'https://help.obsidian.md/cli'],
    ['obsidian-headless', 'ob --help', 'npm install -g obsidian-headless'],
    ['defuddle', 'defuddle --help', 'npm install -g defuddle'],
    ['knap', 'knap --help', 'npm install -g knap'],
  ] as const) {
    const { skill } = await obsidian.load(slug);
    expect(skill.instructions).toContain(check);
    expect(skill.instructions).toContain(remedy);
  }
});
