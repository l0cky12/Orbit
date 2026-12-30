import { strToU8, zipSync } from 'fflate';
import { it, vi } from 'vitest';
import fixture from './docker-compose.fixture.json' with { type: 'json' };
import type { SkillPacks } from '../src/skills/skill-packs.js';
import { enlist } from './cast.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const route = '/v1/skill-packs';
const repository = 'docker/skills';
const key = { repository, packId: 'docker' };
const slugs = [
  'docker-agent-config', 'docker-agent-deploy', 'docker-agent-run', 'docker-build-strategies', 'docker-compose-patterns',
  'docker-destructive-guardrails', 'docker-project-foundations', 'docker-sandboxes-env', 'docker-sandboxes-kits',
  'docker-sandboxes-lifecycle', 'docker-sandboxes-network-credentials',
];
type Overview = ReturnType<SkillPacks['overview']>;

it('offers the eleven Docker skills before a catalog refresh, without enabling them', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const index = await api.call<Overview>('GET', route);
  const pack = index.builtIn.find((catalog) => catalog.repository === repository)?.packs[0];
  expect(pack).toMatchObject({ id: 'docker', name: 'Docker', author: 'Docker', category: 'Developer tools',
    source: 'https://github.com/docker/skills/tree/8afc2c6ef4e0ec2ea8e4ba024d0b884ea930b926' });
  expect(pack?.skills.map(({ name }) => name)).toEqual(slugs);
  expect(index.downloads).toEqual([]);
  await expect(api.call('GET', '/v1/skills/docker-compose-patterns')).rejects.toThrow('no such skill');
});

const slug = 'docker-compose-patterns';
const file = 'references/service-dependencies.md';
const revision = '8afc2c6ef4e0ec2ea8e4ba024d0b884ea930b926';
function archive(files: Record<string, string>) {
  return new Response(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) =>
    [`skills-${revision}/skills/${slug}/${name}`, strToU8(text)]))));
}

it('checks the whole selection before saving, then exposes only downloaded files to the model after restart', async ({ expect, onTestFinished }) => {
  const home = makeHome();
  const first = await startInProcess(home);
  const index = await first.api.call<Overview>('GET', route);
  const version = index.builtIn[0]!.packs[0]!.version;
  let files: Record<string, string> = { ...fixture, [file]: 'changed' };
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url) !== `https://codeload.github.com/docker/skills/zip/${revision}`) throw new Error('Unexpected download');
    return archive(files);
  });
  onTestFinished(() => { mock.mockRestore(); });
  const add = (skills: string[]) => first.api.call<Overview>('POST', route + '/decision',
    { ...key, kind: 'download', previous: null, version, skills, bots: null });
  await expect(add(['compose-patterns'])).rejects.toThrow(/verify/);
  files = { ...fixture, 'unexpected.md': 'Never load me' };
  await expect(add(['compose-patterns', 'agent-run'])).rejects.toThrow(/verify/);
  expect((await first.api.call<Overview>('GET', route)).downloads).toEqual([]);
  const { downloads: [saved] } = await add(['compose-patterns']);
  await first.daemon.stop();
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.send([call('skill_load', { slug }), call('skill_load', { slug, file }),
    call('skill_load', { slug, file: 'unexpected.md' }), call('skill_load', { slug, file: '../SKILL.md' })].join('\n'));
  const [instructions, helper, extra, outside] = await session.results();
  expect(instructions?.output).toContain('# Docker Compose Patterns');
  expect(instructions?.output).toContain(file);
  expect(helper?.output).toBe(fixture[file]);
  expect(extra?.status).toBe('error');
  expect(outside?.status).toBe('error');
  await api.call('POST', route + '/decision', { ...key, kind: 'remove', previous: saved!.revision });
  await session.send(call('skill_load', { slug, file }));
  expect((await session.results()).at(-1)?.status).toBe('error');
});

it('keeps helpers with the approved Bots offline and never overrides a personal skill', async ({ expect, onTestFinished }) => {
  const { api } = await startInProcess(makeHome());
  await enlist(api, 'Ada', 'Bo');
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(archive(fixture)).mockRejectedValue(new Error('Offline'));
  onTestFinished(() => { mock.mockRestore(); });
  const { builtIn } = await api.call<Overview>('GET', route);
  const version = builtIn[0]!.packs[0]!.version;
  const change = (action: object) => api.call<Overview>('POST', route + '/decision', { ...key, skills: ['compose-patterns'], ...action });
  const installed = await change({ kind: 'download', previous: null, version, bots: null });
  const session = await Session.create(api);
  const restrict = await change({ kind: 'access', previous: installed.downloads[0]!.revision, bots: ['bot-ada'] });
  expect(await api.call('GET', '/v1/skills/' + slug + '?botId=bot-ada')).toMatchObject({ files: expect.arrayContaining([file]) });
  await expect(api.call('GET', '/v1/skills/' + slug + '?botId=bot-bo')).rejects.toThrow(/no such skill/);
  await session.send(call('skill_load', { slug, file }));
  expect((await session.results()).at(-1)?.status).toBe('error');
  const restored = await change({ kind: 'access', previous: restrict.downloads[0]!.revision, bots: null });
  await session.send(call('skill_load', { slug, file }));
  expect((await session.results()).at(-1)?.output).toBe(fixture[file]);
  expect(mock).toHaveBeenCalledTimes(1);
  const personal = { name: 'My Compose notes', description: 'Personal', instructions: 'Read my local notes.' };
  await api.call('PUT', '/v1/skills/' + slug, personal);
  await session.send(call('skill_load', { slug, file }));
  expect((await session.results()).at(-1)?.status).toBe('error');
  await api.call('POST', route + '/decision', { ...key, kind: 'remove', previous: restored.downloads[0]!.revision });
  expect(await api.call('GET', '/v1/skills/' + slug)).toMatchObject(personal);
});
