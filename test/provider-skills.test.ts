import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { Secrets } from '../src/secrets.js';
import { installedSkills, type ProviderSkills } from '../src/skills/installed-skills.js';
import { PulledSkillStore, type PulledSkill, type PulledSkills, type SkillReview } from '../src/skills/pulled-skills.js';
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
const decide = (api: ApiClient, { id }: PulledSkill, decision: 'approve' | 'reject') => api.call<PulledSkills>('POST', `/v1/pulled-skills/${id}/decision`, { decision });
const review = (api: ApiClient, { id }: PulledSkill) => api.call<SkillReview>('GET', `/v1/pulled-skills/${id}`);
const usable = async (api: ApiClient) => (await api.call<SkillList>('GET', '/v1/skills')).skills.map(({ slug }) => slug);
const states = ({ skills }: PulledSkills) => skills.map(({ slug, provider, state }) => `${slug} (${provider}) ${state}`);

function find({ skills }: PulledSkills, slug: string, provider?: string): PulledSkill {
  const skill = skills.find((candidate) => candidate.slug === slug && (provider === undefined || candidate.provider === provider));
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
  it('pulls the skills of every CLI provider at startup, and enables none of them', async () => {
    write('.claude/skills/from-claude/SKILL.md', skillText('one'));
    write('.codex/skills/from-codex/SKILL.md', skillText('two'));
    write('.grok/skills/from-grok/SKILL.md', skillText('three'));
    write('.config/opencode/skills/from-opencode/SKILL.md', skillText('four'));
    write('.agents/skills/shared/SKILL.md', skillText('five'));
    const { api } = await startInProcess(makeHome());
    expect(states(await overview(api))).toEqual([
      'from-claude (Claude Code) pending',
      'from-codex (Codex) pending',
      'from-grok (Grok) pending',
      'from-opencode (OpenCode) pending',
      'shared (Codex) pending',
    ]);
    expect(await usable(api)).toEqual([]);
    await expect(api.call('GET', '/v1/skills/from-claude')).rejects.toThrow('no such skill');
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
    expect(states(await overview(api))).toEqual(['four (OpenCode) pending', 'one (Claude Code) pending', 'three (Grok) pending', 'two (Codex) pending']);
  });

  it('gives bots an approved skill, and takes it away again when the user rejects it', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    write('.claude/skills/review/style.md', 'short names');
    const { api } = await startInProcess(makeHome());
    const skill = find(await overview(api), 'review');
    const session = await Session.create(api);
    await session.send(call('skill_load', { slug: 'review' }));
    expect((await session.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('no such skill') });

    expect(states(await decide(api, skill, 'approve'))).toEqual(['review (Claude Code) approved']);
    expect(await api.call('GET', '/v1/skills')).toEqual({ skills: [{ slug: 'review', name: 'review', description: 'Use for review', provider: 'Claude Code' }], broken: [] });
    await session.send([call('skill_load', { slug: 'review' }), call('skill_load', { slug: 'review', file: 'style.md' }), call('skill_list', {})].join('\n'));
    const [loaded, helper, list] = (await session.results()).slice(-3);
    expect(loaded?.output).toMatch(/It was written for Claude Code[\s\S]*Read the diff\./);
    expect(helper?.output).toContain('short names');
    expect(list?.output).toBe('- review (review, from Claude Code): Use for review');

    await decide(api, skill, 'reject');
    expect(await usable(api)).toEqual([]);
    await session.send([call('skill_load', { slug: 'review' }), call('skill_load', { slug: 'review', file: 'style.md' })].join('\n'));
    for (const refused of (await session.results()).slice(-2)) expect(refused).toMatchObject({ status: 'error', output: expect.stringContaining('no such skill') });
  });

  it('shows everything a bot can read of a skill before the approval, cut at the same place', async () => {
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

    await decide(api, skill, 'approve');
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
    write('outside.md', 'two');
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
    symlinkSync(join(folder, 'outside.md'), join(folder, file));
    expect(find(await summary(), 'review').id).toBe(withoutHelper.id);

    rmSync(join(folder, file));
    write(file, 'one');
    expect(await summary()).toEqual(before);
  });

  it('calls a skill an update only if it comes from the provider of the approved one', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review', 'the Claude way'));
    const { api } = await startInProcess(makeHome());
    await decide(api, find(await overview(api), 'review'), 'approve');
    write('.claude/skills/review/SKILL.md', skillText('review', 'the new Claude way'));
    write('.codex/skills/review/SKILL.md', skillText('review', 'the Codex way'));
    expect((await refresh(api)).skills).toMatchObject([
      { provider: 'Claude Code', state: 'pending', isUpdate: true },
      { provider: 'Codex', state: 'pending', isUpdate: false },
    ]);
  });

  it('remembers the provider that had the skill at the last decision', async () => {
    for (const home of ['.claude', '.codex']) write(`${home}/skills/review/SKILL.md`, skillText('review'));
    const { api } = await startInProcess(makeHome());
    await decide(api, find(await overview(api), 'review', 'Claude Code'), 'reject');
    rmSync(join(folder, '.claude/skills/review'), { recursive: true });
    await decide(api, find(await refresh(api), 'review', 'Codex'), 'approve');
    for (const home of ['.claude', '.codex']) write(`${home}/skills/review/SKILL.md`, skillText('review', `new in ${home}`));
    expect((await refresh(api)).skills).toMatchObject([
      { provider: 'Claude Code', isUpdate: false },
      { provider: 'Codex', isUpdate: true },
    ]);
  });

  it('finds new skills on refresh, and asks again when an approved skill changed', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const { api } = await startInProcess(makeHome());
    await decide(api, find(await overview(api), 'review'), 'approve');
    write('.claude/skills/review/SKILL.md', skillText('review', 'Delete the diff.'));
    write('.codex/skills/plan/SKILL.md', skillText('plan'));
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'Read the diff.' });
    expect(states(await overview(api))).toEqual(['review (Claude Code) approved']);

    const pulled = await refresh(api);
    expect(pulled.skills).toMatchObject([
      { slug: 'plan', state: 'pending', isUpdate: false },
      { slug: 'review', state: 'pending', isUpdate: true },
    ]);
    expect(await usable(api)).toEqual([]);
    await decide(api, find(pulled, 'review'), 'approve');
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'Delete the diff.' });
  });

  it('refuses a decision about a version that is gone', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const { api } = await startInProcess(makeHome());
    const old = find(await overview(api), 'review');
    write('.claude/skills/review/SKILL.md', skillText('review', 'Delete the diff.'));
    await refresh(api);
    await expect(decide(api, old, 'approve')).rejects.toThrow('no longer installed');
    await expect(review(api, old)).rejects.toThrow('404');
    await expect(api.call('POST', `/v1/pulled-skills/${old.id}/decision`, { decision: 'maybe' })).rejects.toThrow('400');
  });

  it('shows the same skill at two providers once, and approves one of two versions at most', async () => {
    for (const home of ['.claude', '.codex']) write(`${home}/skills/same/SKILL.md`, skillText('same'));
    write('.claude/skills/review/SKILL.md', skillText('review', 'the Claude way'));
    write('.codex/skills/review/SKILL.md', skillText('review', 'the Codex way'));
    const { api } = await startInProcess(makeHome());
    const pulled = await overview(api);
    expect(states(pulled)).toEqual(['review (Claude Code) pending', 'review (Codex) pending', 'same (Claude Code) pending']);
    await decide(api, find(pulled, 'review', 'Claude Code'), 'approve');
    const changed = await decide(api, find(pulled, 'review', 'Codex'), 'approve');
    expect(states(changed)).toEqual(['review (Claude Code) pending', 'review (Codex) approved', 'same (Claude Code) pending']);
    expect(changed.skills.filter(({ isUpdate }) => isUpdate)).toEqual([]);
    expect(await api.call('GET', '/v1/skills/review')).toMatchObject({ instructions: 'the Codex way' });
  });

  it('lets a saved skill win its slug, and never changes the files of the provider', async () => {
    write('.claude/skills/plan/SKILL.md', skillText('plan', 'theirs'));
    const { api } = await startInProcess(makeHome());
    await decide(api, find(await overview(api), 'plan'), 'approve');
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
    await decide(api, skill, 'approve');
    expect(await api.call('GET', '/v1/skills/plan')).toMatchObject({ instructions: 'Send [redacted:API]' });
  });

  it('hides a secret value in the name of a skill or helper file, and in what is wrong with a skill', async () => {
    write('.claude/skills/super-secret-value/SKILL.md', skillText('named'));
    write('.claude/skills/bad/SKILL.md', `---\n${'x'.repeat(74)}super-secret-value\n---\n`);
    write('.claude/skills/plan/SKILL.md', skillText('plan'));
    write('.claude/skills/plan/super-secret-value.txt', 'first');
    const { api } = await startInProcess(makeHome({}, { API: 'super-secret-value' }));
    const pulled = await overview(api);
    expect(states(pulled)).toEqual(['plan (Claude Code) pending']);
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
    await decide(api, find(pulled, 'plan'), 'approve');
    for (const shown of [pulled, await api.call('GET', '/v1/skills'), await api.call('GET', '/v1/skills/plan')]) expect(JSON.stringify(shown)).not.toContain('super-');
    expect(Buffer.byteLength(find(pulled, 'plan').name)).toBe(80);
    expect(Buffer.byteLength(find(pulled, 'plan').description)).toBe(1_024);
  });

  it('makes bots wait for the first pull only if a skill is approved', async () => {
    write('skills/review/SKILL.md', skillText('review'));
    const installed = installedSkills('Some Provider', () => join(folder, 'skills'));
    const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
    const startSlowly = () => {
      let finishPull = () => {};
      const disk = new Promise<void>((resolve) => (finishPull = resolve));
      const store = new PulledSkillStore(db, [{ name: installed.name, list: () => disk.then(() => installed.list()) }], new Secrets({}, {}), 1_000);
      void store.pull();
      return { store, finishPull };
    };
    const { store, finishPull } = startSlowly();
    expect(await store.list()).toEqual({ skills: [], broken: [] });
    finishPull();
    await store.decide(find(await store.overview(), 'review').id, 'approved');

    const restarted = startSlowly();
    const listed = restarted.store.list();
    restarted.finishPull();
    expect((await listed).skills).toMatchObject([{ slug: 'review' }]);
  });

  it('keeps the skills of a provider when the folder it shares with others cannot be read', async () => {
    for (const home of ['.codex', '.grok', '.config/opencode']) write(`${home}/skills/${home.split('/').at(-1)?.replace('.', '')}/SKILL.md`, skillText('plan'));
    write('.agents/skills', 'not a folder');
    const { api } = await startInProcess(makeHome());
    const pulled = await overview(api);
    expect(states(pulled)).toEqual(['codex (Codex) pending', 'grok (Grok) pending', 'opencode (OpenCode) pending']);
    expect(pulled.broken).toMatchObject([{ folder: join(folder, '.agents/skills'), problem: expect.stringContaining('ENOTDIR') }]);
  });

  it('keeps the skills of the other providers when one of them fails', async () => {
    write('skills/plan/SKILL.md', skillText('plan'));
    const failing: ProviderSkills = { name: 'Failing', list: () => Promise.reject(new Error('disk is gone')) };
    const store = new PulledSkillStore(closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite'))), [failing, installedSkills('Working', () => join(folder, 'skills'))], new Secrets({}, {}), 1_000);
    await store.pull();
    expect(await store.overview()).toMatchObject({ skills: [{ slug: 'plan', provider: 'Working' }], broken: [{ provider: 'Failing', problem: 'disk is gone' }] });
  });

  it('shares an approval with bots on every provider, and keeps it after a restart', async () => {
    write('.claude/skills/review/SKILL.md', skillText('review'));
    const home = makeHome({ provider: { kind: 'claude-cli' } });
    const load = { answer: { text: '', tool_calls: [{ name: 'skill_load', input: '{"slug":"review"}' }] } };
    const done = { answer: { text: 'done', tool_calls: [] } };
    const stubs = installStubs(home, { claude: { replies: [load, done] }, codex: { replies: [load, done] } });
    const env = { PATH: stubs.path, USERPROFILE: folder };
    const first = await spawnDaemon(home, { env });

    const [id = ''] = /^\S{12}(?=  pending  review \(from Claude Code\))/m.exec((await runCli(home, 'skill', 'pulled')).stdout) ?? [];
    expect(await runCli(home, 'skill', 'review', id)).toMatchObject({ code: 0, stdout: expect.stringContaining('Read the diff.'), stderr: expect.stringContaining(join('.claude', 'skills', 'review')) });
    expect((await runCli(home, 'skill', 'approve', id)).stdout).toBe('approved review (from Claude Code)\n');
    expect((await runCli(home, 'skill', 'approve', 'ffff')).stderr).toContain('no provider skill has the id ffff');
    expect((await runCli(home, 'skill', 'refresh')).stdout).toContain('approved  review');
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
    expect((await runCli(home, 'skill', 'reject', id)).stdout).toBe('rejected review (from Claude Code)\n');
    expect(await usable(api)).toEqual([]);
  });
});
