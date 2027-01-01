import { ordinary } from './review-fixture.js';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { Secrets } from '../src/secrets.js';
import { installedSkills, type ProviderSkills } from '../src/skills/installed-skills.js';
import { PulledSkillStore, type PulledSkill, type PulledSkills, type SkillReview } from '../src/skills/pulled-skills.js';
import { SkillAccess, type AccessChange } from '../src/skills/skill-access.js';
import type { Skill, SkillList } from '../src/skills/skills.js';
import { call, closeLater, makeHome, runCli, Session, spawnDaemon, startInProcess } from './helpers.js';
import { installStubs } from './stubs.js';

const skillText = (name: string, instructions = 'Read the diff.') => `---\nname: ${name}\ndescription: Use for ${name}\n---\n\n${instructions}`;
let folder: string;

function write(path: string, text: string) {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'provider-skills-'));
  vi.stubEnv('HOME', folder);
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', folder);
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

const overview = (api: ApiClient) => api.call<PulledSkills>('GET', '/v1/pulled-skills');
const refresh = (api: ApiClient) => api.call<PulledSkills>('POST', '/v1/pulled-skills/refresh');
const change = (api: ApiClient, body: AccessChange) => api.call<PulledSkills>('POST', '/v1/pulled-skills/access', body);
const turn = (api: ApiClient, slug: string, enabled: boolean) => change(api, { kind: 'skill', slug, enabled });
const review = (api: ApiClient, { id }: PulledSkill) => api.call<SkillReview>('GET', `/v1/pulled-skills/${id}`);
const usable = async (api: ApiClient) => (await api.call<SkillList>('GET', '/v1/skills')).skills.map(({ slug }) => slug);
const found = ({ skills }: PulledSkills) => skills.map(({ slug, provider }) => `${slug} (${provider})`);

function find({ skills }: PulledSkills, slug: string): PulledSkill {
  const skill = skills.find((candidate) => candidate.slug === slug);
  if (!skill) throw new Error(`${slug} was not pulled`);
  return skill;
}

describe('the skills installed for a provider', () => {
  const installed = installedSkills('Some Provider', () => join(folder, 'skills'), () => join(folder, 'missing'));
  const read = async (slug: string) => {
    const skill = (await installed.list()).skills.find((candidate) => candidate.slug === slug);
    if (!skill) throw new Error(`${slug} is not listed`);
    return skill;
  };

  it('lists the skills a bot may use, and says what is wrong with the ones it cannot read', async () => {
    write('skills/review/SKILL.md', skillText('review'));
    write('skills/review/notes/style.md', 'short names');
    write('skills/plain-text/SKILL.md', '# Tidy the notes\n\nSort them.');
    write('skills/deploy/SKILL.md', '---\nname: Deploy\ndescription: Ship it\ndisable-model-invocation: true\n---\n\nShip.');
    write('skills/huge/SKILL.md', skillText('huge', 'x'.repeat(131_072)));
    write('skills/Bad_Name/SKILL.md', skillText('bad'));
    write('skills/.system/hidden/SKILL.md', skillText('hidden'));
    write('skills/no-skill-here/README.md', 'nothing');
    symlinkSync(join(folder, 'gone'), join(folder, 'skills/broken-link'), 'junction');
    const { skills, broken } = await installed.list();
    expect(skills).toMatchObject([
      { slug: 'plain-text', name: 'plain-text', description: 'Tidy the notes', files: [] },
      { slug: 'review', name: 'review', description: 'Use for review', instructions: 'Read the diff.', files: ['notes/style.md'], folder: join(folder, 'skills/review') },
    ]);
    expect(broken).toEqual([
      { folder: join(folder, 'skills/Bad_Name'), problem: expect.stringContaining('lowercase letters') },
      { folder: join(folder, 'skills/huge'), problem: 'SKILL.md is larger than 131072 bytes' },
    ]);
  });

  it('keeps a linked skill inside the folder its link leads to', async () => {
    write('elsewhere/linked/SKILL.md', skillText('linked'));
    write('elsewhere/private.txt', 'private text');
    mkdirSync(join(folder, 'skills'));
    symlinkSync(join(folder, 'elsewhere/linked'), join(folder, 'skills/linked'), 'junction');
    const linkedFile = process.platform === 'win32' ? 'up/private.txt' : 'private.txt';
    if (process.platform === 'win32') symlinkSync(join(folder, 'elsewhere'), join(folder, 'elsewhere/linked/up'), 'junction');
    else symlinkSync(join(folder, 'elsewhere/private.txt'), join(folder, 'elsewhere/linked/private.txt'));
    const linked = await read('linked');
    expect(linked.files).toEqual([]);
    for (const file of [linkedFile, '../private.txt']) await expect(linked.readFile(file, 100)).rejects.toThrow('has no file');
  });

  it('gives a skill a new id when its text or a helper file changes, and refuses a helper file that changed', async () => {
    write('skills/review/SKILL.md', skillText('review'));
    write('skills/review/style.md', 'short names');
    const before = await read('review');
    expect((await read('review')).id).toBe(before.id);
    expect(await before.readFile('style.md', 5)).toEqual({ bytes: Buffer.from('short'), truncated: true });

    write('skills/review/style.md', 'long names');
    await expect(before.readFile('style.md', 100)).rejects.toThrow('has changed since');
    const after = await read('review');
    expect(after.id).not.toBe(before.id);
    write('skills/review/SKILL.md', skillText('review', 'Skip the diff.'));
    expect((await read('review')).id).not.toBe(after.id);
  });

  it('does not offer a helper file that is too large to check', async () => {
    write('skills/review/SKILL.md', skillText('review'));
    write('skills/review/data.bin', 'x'.repeat(1_048_577));
    expect((await read('review')).files).toEqual([]);
  });
});

describe('provider skills in agentd', () => {
  it('gives bots the skills of every CLI provider at startup, without an approval', async () => {
    write('.claude/skills/from-claude/SKILL.md', skillText('one'));
    write('.codex/skills/from-codex/SKILL.md', skillText('two'));
    write('.grok/skills/from-grok/SKILL.md', skillText('three'));
    write('.config/opencode/skills/from-opencode/SKILL.md', skillText('four'));
    write('.agents/skills/shared/SKILL.md', skillText('five'));
    const { api } = await startInProcess(makeHome());
    const pulled = await overview(api);
    expect(found(pulled)).toEqual(['from-claude (Claude Code)', 'from-codex (Codex)', 'from-grok (Grok)', 'from-opencode (OpenCode)', 'shared (Codex)']);
    for (const skill of pulled.skills) expect(skill).toMatchObject({ enabled: true, bots: null, state: 'approved', isUpdate: false });
    expect(await usable(api)).toEqual(['from-claude', 'from-codex', 'from-grok', 'from-opencode', 'shared']);
  });

  it('reads the folders that the environment names', async () => {
    write('a/skills/one/SKILL.md', skillText('one'));
    write('b/skills/two/SKILL.md', skillText('two'));
    write('c/skills/three/SKILL.md', skillText('three'));
    write('d/opencode/skills/four/SKILL.md', skillText('four'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(folder, 'a'));
    vi.stubEnv('CODEX_HOME', join(folder, 'b'));
    vi.stubEnv('GROK_HOME', join(folder, 'c'));
    vi.stubEnv('XDG_CONFIG_HOME', join(folder, 'd'));
    const { api } = await startInProcess(makeHome());
    expect(found(await overview(api))).toEqual(['four (OpenCode)', 'one (Claude Code)', 'three (Grok)', 'two (Codex)']);
  });

  it('gives bots a skill at once, and takes it away when the user turns it off', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    write('.claude/skills/review/style.md', 'short names');
    const { api } = await startInProcess(makeHome());
    expect(await api.call('GET', '/v1/skills')).toEqual({ skills: [{ slug: 'review', name: 'review', description: 'Use for review', provider: 'Claude Code' }], broken: [] });
    const session = await Session.create(api);
    await session.send([call('skill_load', { slug: 'review' }), call('skill_load', { slug: 'review', file: 'style.md' }), call('skill_list', {})].join('\n'));
    const [loaded, helper, list] = await session.results();
    expect(loaded?.output).toMatch(/It was written for Claude Code[\s\S]*Read the diff\./);
    expect(helper?.output).toContain('short names');
    expect(list?.output).toBe('- review (review, from Claude Code): Use for review');

    expect(find(await turn(api, 'review', false), 'review')).toMatchObject({ enabled: false, state: 'rejected' });
    expect(await usable(api)).toEqual([]);
    await session.send([call('skill_load', { slug: 'review' }), call('skill_load', { slug: 'review', file: 'style.md' })].join('\n'));
    for (const refused of (await session.results()).slice(-2)) expect(refused).toMatchObject({ status: 'error', output: expect.stringContaining('no such skill') });
    await turn(api, 'review', true);
    expect(await usable(api)).toEqual(['review']);
  });

  it('refuses the approve and reject of older apps with a clear error, and changes nothing', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const { api } = await startInProcess(makeHome());
    const { id } = find(await overview(api), 'review');
    for (const decision of ['approve', 'reject']) {
      await expect(api.call('POST', `/v1/pulled-skills/${id}/decision`, { decision })).rejects.toThrow(/409.*no longer asks.*Settings, Skills/);
    }
    expect(await usable(api)).toEqual(['review']);
  });

  it('shows everything a bot can read of a skill, cut at the same place', async () => {
    const source = `---\nname: review\ndescription: Use for review\nallowed-tools: Bash\n---\n\n${'Read the diff. '.repeat(20)}`;
    write('.claude/skills/review/SKILL.md', source);
    write('.claude/skills/review/short.md', 'short names');
    write('.claude/skills/review/long.md', 'long names '.repeat(100));
    const { api } = await startInProcess(makeHome({ outputLimitBytes: 600 }));
    const skill = find(await overview(api), 'review');
    const shown = await review(api, skill);
    expect(shown).toEqual({
      source,
      files: [
        { name: 'long.md', text: expect.stringMatching(/^long names [^]*\[output cut\]$/) },
        { name: 'short.md', text: 'short names' },
      ],
    });

    const session = await Session.create(api);
    await session.send(shown.files.map(({ name }) => call('skill_load', { slug: 'review', file: name })).join('\n'));
    expect((await session.results()).map(({ output }) => output)).toEqual(shown.files.map(({ text }) => text));
  });

  it('does not show a helper file that changed since the pull', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    write('.claude/skills/review/style.md', 'short names');
    const { api } = await startInProcess(makeHome());
    const skill = find(await overview(api), 'review');
    write('.claude/skills/review/style.md', 'long names');
    await expect(review(api, skill)).rejects.toThrow('has changed since');
  });

  it('refreshes same-size helper edits, skips oversized and linked helpers, and recovers their previous versions', async () => {
    const root = '.claude/skills';
    const file = `${root}/review/help.md`;
    write(`${root}/review/SKILL.md`, skillText('review'));
    write(file, 'one');
    write(`${root}/first/SKILL.md`, skillText('first'));
    write(`${root}/first/empty.md`, '');
    write('outside/help.md', 'two');
    const timestamp = new Date('2025-01-01');
    utimesSync(join(folder, file), timestamp, timestamp);
    const { api } = await startInProcess(makeHome());
    const summary = async () => {
      const pulled = await refresh(api);
      expect(pulled.broken).toEqual([]);
      expect(pulled.skills.map(({ slug }) => slug)).toEqual(['first', 'review']);
      return pulled;
    };
    const before = await summary();
    const first = find(before, 'first');
    expect((await review(api, first)).files).toEqual([{ name: 'empty.md', text: '' }]);

    write(file, 'two');
    utimesSync(join(folder, file), timestamp, timestamp);
    const updated = find(await summary(), 'review');
    expect(updated.id).not.toBe(find(before, 'review').id);
    expect((await review(api, updated)).files).toEqual([{ name: 'help.md', text: 'two' }]);

    write(file, 'x'.repeat(1_048_577));
    const withoutHelper = find(await summary(), 'review');
    expect((await review(api, withoutHelper)).files).toEqual([]);
    rmSync(join(folder, file));
    try {
      symlinkSync(join(folder, 'outside/help.md'), join(folder, file));
    } catch (error) {
      // A standard Windows account can create junctions even when file symlinks require Developer Mode.
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      symlinkSync(join(folder, 'outside'), join(folder, file), 'junction');
    }
    expect(find(await summary(), 'review').id).toBe(withoutHelper.id);

    rmSync(join(folder, file));
    write(file, 'one');
    expect(await summary()).toEqual(before);
  });

  it('uses new and edited skills after a refresh, and drops the ones that are gone', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    write('.claude/skills/old/SKILL.md', skillText('old'));
    const { api } = await startInProcess(makeHome());
    const before = find(await overview(api), 'review');
    write('.claude/skills/review/SKILL.md', skillText('review', 'Read the whole diff.'));
    write('.codex/skills/plan/SKILL.md', skillText('plan'));
    rmSync(join(folder, '.claude/skills/old'), { recursive: true });
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'Read the diff.' });

    expect(found(await refresh(api))).toEqual(['plan (Codex)', 'review (Claude Code)']);
    expect(await usable(api)).toEqual(['plan', 'review']);
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'Read the whole diff.' });
    await expect(review(api, before)).rejects.toThrow('no longer installed');
  });

  it('keeps a skill off after an edit, an uninstall and a restart', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const home = makeHome();
    const first = await startInProcess(home);
    await turn(first.api, 'review', false);
    write('.claude/skills/review/SKILL.md', skillText('review', 'Edited.'));
    expect(find(await refresh(first.api), 'review').enabled).toBe(false);
    rmSync(join(folder, '.claude/skills/review'), { recursive: true });
    expect((await refresh(first.api)).skills).toEqual([]);
    await expect(turn(first.api, 'review', true)).rejects.toThrow('no such skill');
    write('.claude/skills/review/SKILL.md', skillText('review', 'Installed again.'));
    expect(find(await refresh(first.api), 'review').enabled).toBe(false);
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await usable(api)).toEqual([]);
  });

  it('uses the copy of the first provider after a refresh, a restart and an edit, and names the others', async () => {
    for (const home of ['.claude', '.codex']) write(`${home}/skills/same/SKILL.md`, skillText('same'));
    write('.codex/skills/review/SKILL.md', skillText('review', 'the Codex way'));
    write('.claude/skills/review/SKILL.md', skillText('review', 'the Claude way'));
    const home = makeHome();
    const first = await startInProcess(home);
    const check = async (api: ApiClient, pulled: PulledSkills, instructions: string) => {
      expect(pulled.skills).toMatchObject([{ slug: 'review', provider: 'Claude Code', others: ['Codex'] }, { slug: 'same', provider: 'Claude Code', others: [] }]);
      expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions, provider: 'Claude Code' });
    };
    await check(first.api, await overview(first.api), 'the Claude way');
    write('.codex/skills/review/SKILL.md', skillText('review', 'the newer Codex way'));
    await check(first.api, await refresh(first.api), 'the Claude way');
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    await check(api, await overview(api), 'the Claude way');
    write('.claude/skills/review/SKILL.md', skillText('review', 'the new Claude way'));
    await check(api, await refresh(api), 'the new Claude way');
    rmSync(join(folder, '.claude/skills/review'), { recursive: true });
    await refresh(api);
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'the newer Codex way', provider: 'Codex' });
  });

  it('lets a saved skill win its slug, and never changes the files of the provider', async () => {
    write('.claude/skills/plan/SKILL.md', skillText('plan', 'theirs'));
    const { api } = await startInProcess(makeHome());
    await expect(api.call('DELETE', '/v1/skills/plan')).rejects.toThrow('no such skill');
    await api.call('PUT', '/v1/skills/plan', { name: 'Plan', description: 'My plan', instructions: 'mine' });
    expect(await api.call('GET', '/v1/skills')).toMatchObject({ skills: [{ slug: 'plan', description: 'My plan' }] });
    expect(await api.call('GET', '/v1/skills/plan')).toMatchObject({ instructions: 'mine' });
    await api.call('DELETE', '/v1/skills/plan');
    expect(await api.call('GET', '/v1/skills/plan')).toMatchObject({ instructions: 'theirs', provider: 'Claude Code' });
  });

  it('hides secret values', async () => {
    write('.claude/skills/plan/SKILL.md', skillText('plan', 'Send super-secret-value'));
    write('.claude/skills/plan/key.txt', 'super-secret-value');
    const { api } = await startInProcess(makeHome({}, { API: 'super-secret-value' }));
    const skill = find(await overview(api), 'plan');
    expect(await review(api, skill)).toEqual({ source: skillText('plan', 'Send [redacted:API]'), files: [{ name: 'key.txt', text: '[redacted:API]' }] });
    expect(await api.call('GET', '/v1/skills/plan')).toMatchObject({ instructions: 'Send [redacted:API]' });
  });

  it('hides a secret value in the name of a skill or helper file, and in what is wrong with a skill', async () => {
    write('.claude/skills/super-secret-value/SKILL.md', skillText('named'));
    write('.claude/skills/bad/SKILL.md', `---\n${'x'.repeat(74)}super-secret-value\n---\n`);
    write('.claude/skills/plan/SKILL.md', skillText('plan'));
    write('.claude/skills/plan/super-secret-value.txt', 'first');
    const { api } = await startInProcess(makeHome({}, { API: 'super-secret-value' }));
    const pulled = await overview(api);
    expect(found(pulled)).toEqual(['plan (Claude Code)']);
    expect(pulled.broken).toMatchObject([
      { folder: join(folder, '.claude/skills/bad'), problem: 'line 2 of SKILL.md is in the frontmatter, but it is not "key: value"' },
      { folder: join(folder, '.claude/skills/[redacted:API]'), problem: 'the folder name has a secret value in it' },
    ]);
    write('.claude/skills/plan/super-secret-value.txt', 'second');
    const refused = await review(api, find(pulled, 'plan')).catch(String);
    expect(refused).toContain('has changed since');
    expect(refused).not.toContain('super-');
  });

  it('hides a secret value where a long name or description is cut', async () => {
    const name = `${'n'.repeat(70)} super-secret-value`;
    const description = `${'d'.repeat(1_010)} super-secret-value`;
    write('.claude/skills/plan/SKILL.md', `---\nname: ${name}\ndescription: ${description}\n---\n\nPlan.`);
    const { api } = await startInProcess(makeHome({}, { API: 'super-secret-value' }));
    const pulled = await overview(api);
    for (const shown of [pulled, await api.call('GET', '/v1/skills'), await api.call('GET', '/v1/skills/plan')]) expect(JSON.stringify(shown)).not.toContain('super-');
    expect(Buffer.byteLength(find(pulled, 'plan').name)).toBe(80);
    expect(Buffer.byteLength(find(pulled, 'plan').description)).toBe(1_024);
  });

  it('makes bots wait for the first pull, so that the first message after a restart knows every skill', async () => {
    write('skills/review/SKILL.md', skillText('review'));
    const installed = installedSkills('Some Provider', () => join(folder, 'skills'));
    let finishPull = () => {};
    const disk = new Promise<void>((resolve) => (finishPull = resolve));
    const access = new SkillAccess(closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite'))));
    const store = new PulledSkillStore(access, [{ name: installed.name, list: () => disk.then(() => installed.list()) }], new Secrets({}, {}), 1_000);
    void store.pull();
    const listed = store.list();
    finishPull();
    expect((await listed).skills).toMatchObject([{ slug: 'review' }]);
  });

  it('keeps the skills of a provider when the folder it shares with others cannot be read', async () => {
    for (const home of ['.codex', '.grok', '.config/opencode']) write(`${home}/skills/${home.split('/').at(-1)?.replace('.', '')}/SKILL.md`, skillText('plan'));
    write('.agents/skills', 'not a folder');
    const { api } = await startInProcess(makeHome());
    const pulled = await overview(api);
    expect(found(pulled)).toEqual(['codex (Codex)', 'grok (Grok)', 'opencode (OpenCode)']);
    expect(pulled.broken).toMatchObject([{ folder: join(folder, '.agents/skills'), problem: expect.stringContaining('ENOTDIR') }]);
  });

  it('keeps the skills of the other providers when one of them fails', async () => {
    write('skills/plan/SKILL.md', skillText('plan'));
    const failing: ProviderSkills = { name: 'Failing', list: () => Promise.reject(new Error('disk is gone')) };
    const store = new PulledSkillStore(new SkillAccess(closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')))), [failing, installedSkills('Working', () => join(folder, 'skills'))], new Secrets({}, {}), 1_000);
    await store.pull();
    expect(await store.overview()).toMatchObject({ skills: [{ slug: 'plan', provider: 'Working' }], broken: [{ provider: 'Failing', problem: 'disk is gone' }] });
  });

  it('gives a skill to bots on every provider, also after a restart, and agentctl turns it off and on', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const home = makeHome({ provider: { kind: 'claude-cli' } });
    const load = { answer: { text: '', tool_calls: [{ name: 'skill_load', input: '{"slug":"review"}' }] } };
    const done = { answer: { text: 'done', tool_calls: [] } };
    const review = { answer: { text: JSON.stringify(ordinary), tool_calls: [] } };
    const stubs = installStubs(home, { claude: { review, replies: [load, done] }, codex: { review, replies: [load, done] } });
    const env = { PATH: stubs.path, USERPROFILE: folder };
    const first = await spawnDaemon(home, { env });

    const [id = ''] = /^\S{12}(?=  on  other  review \(from Claude Code\))/m.exec((await runCli(home, 'skill', 'pulled')).stdout) ?? [];
    expect(await runCli(home, 'skill', 'review', id)).toMatchObject({ code: 0, stdout: expect.stringContaining('Read the diff.'), stderr: expect.stringContaining(join('.claude', 'skills', 'review')) });
    expect((await runCli(home, 'skill', 'review', 'ffff')).stderr).toContain('no provider skill has the id ffff');
    for (const old of ['approve', 'reject']) expect(await runCli(home, 'skill', old, id)).toMatchObject({ code: 1, stderr: expect.stringContaining('agentctl skill off') });
    expect((await runCli(home, 'skill', 'off', 'review')).stdout).toBe('review is off\n');
    expect((await runCli(home, 'skill', 'refresh')).stdout).toContain('off  other  review');
    expect((await runCli(home, 'skill', 'list')).stdout).toBe('No skills are saved.\n');
    const other = (enabled: boolean) => first.api.call('POST', '/v1/pulled-skills/access', { kind: 'group', group: 'other', enabled });
    await other(false);
    expect((await runCli(home, 'skill', 'on', 'review')).stdout).toContain('review is on, but no Bot can use it, because its category other is off.');
    await other(true);
    expect((await runCli(home, 'skill', 'on', 'review')).stdout).toBe('review is on\n');
    expect((await runCli(home, 'skill', 'list')).stdout).toContain('- review (review, from Claude Code): Use for review');
    await first.kill('SIGTERM');

    const { api } = await spawnDaemon(home, { env });
    for (const provider of ['claude-cli', 'codex-cli']) {
      const session = new Session(api, (await api.call<{ id: string }>('POST', '/v1/sessions', { selection: { provider } })).id);
      await session.send('review this');
      expect((await session.results())[0]).toMatchObject({ status: 'ok', output: expect.stringContaining('Read the diff.') });
    }
    expect(stubs.recorded('codex')[0]?.instructions).toContain('- review (review, from Claude Code): Use for review');
    expect((await api.call<Skill>('GET', '/v1/skills/review')).provider).toBe('Claude Code');
    expect(readdirSync(join(home.path, 'skills'))).toEqual([]);
  });
});
