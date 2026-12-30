import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import type { ModelReply, ModelRequest, Provider } from '../src/provider.js';
import type { PulledSkills } from '../src/skills/pulled-skills.js';
import { SkillAccess, type AccessChange } from '../src/skills/skill-access.js';
import type { SkillList } from '../src/skills/skills.js';
import { enlist } from './cast.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'skill-access-'));
  vi.stubEnv('HOME', folder);
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', folder);
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

function install(slug: string, description = `Use for ${slug}`) {
  mkdirSync(join(folder, '.claude/skills', slug), { recursive: true });
  writeFileSync(join(folder, '.claude/skills', slug, 'SKILL.md'), `---\nname: ${slug}\ndescription: ${description}\n---\n\nDo ${slug}.`);
}

/** Answers what `answers` has for the slugs it is asked about, and an ordinary turn with "ok". */
class Sorter implements Provider {
  readonly asked: string[][] = [];
  answers: Record<string, unknown> = {};
  wrap = (json: string) => json;
  #ready: Promise<void> = Promise.resolve();
  /** Holds every answer back until the caller calls the function it gets. */
  pause(): () => void {
    let answer = () => {};
    this.#ready = new Promise((resolve) => (answer = resolve));
    return () => answer();
  }
  async complete({ allowTools, messages }: ModelRequest): Promise<ModelReply> {
    let text = 'ok';
    if (!allowTools) {
      const slugs = (JSON.parse(String(messages[0]?.content[0]?.type === 'text' && messages[0].content[0].text)) as { slug: string }[]).map(({ slug }) => slug);
      this.asked.push(slugs);
      await this.#ready;
      text = this.wrap(JSON.stringify(Object.fromEntries(slugs.filter((slug) => slug in this.answers).map((slug) => [slug, this.answers[slug]]))));
    }
    return { content: [{ type: 'text', text }], stopReason: 'end_turn', stopDetail: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'stub' };
  }
}

const overview = (api: ApiClient) => api.call<PulledSkills>('GET', '/v1/pulled-skills');
const refresh = (api: ApiClient) => api.call<PulledSkills>('POST', '/v1/pulled-skills/refresh');
const change = (api: ApiClient, body: AccessChange) => api.call<PulledSkills>('POST', '/v1/pulled-skills/access', body);
const usable = async (api: ApiClient, query = '') => (await api.call<SkillList>('GET', `/v1/skills${query}`)).skills.map(({ slug }) => slug);
const filed = ({ skills }: PulledSkills) => Object.fromEntries(skills.map(({ slug, category, summary }) => [slug, [category, summary]]));
const sorted = async (api: ApiClient) => {
  await until('the skills are sorted', async () => !(await overview(api)).isSorting);
  return overview(api);
};
const [quill, pip] = ['bot-quill', 'bot-pip'];

const three = () => {
  for (const slug of ['invoice', 'recipe', 'sketch']) install(slug);
  const sorter = new Sorter();
  sorter.answers = { invoice: ['work', 'Write an invoice'], recipe: ['personal', 'Plan a meal'], sketch: ['other', 'Draw a picture'] };
  return sorter;
};

describe('sorting', () => {
  it('files each skill once, also after a restart, and never overrules the user', async () => {
    const sorter = three();
    const home = makeHome();
    const first = await startInProcess(home, sorter);
    expect(filed(await sorted(first.api))).toEqual({ invoice: ['work', 'Write an invoice'], recipe: ['personal', 'Plan a meal'], sketch: ['other', 'Draw a picture'] });
    expect(filed(await change(first.api, { kind: 'skill', slug: 'sketch', category: 'work' }))).toMatchObject({ sketch: ['work', 'Draw a picture'] });
    await first.daemon.stop();
    const { api } = await startInProcess(home, sorter);
    expect(filed(await sorted(api))).toMatchObject({ sketch: ['work', 'Draw a picture'] });
    expect(sorter.asked).toEqual([['invoice', 'recipe', 'sketch']]);

    install('sketch', 'Use for paintings');
    install('budget');
    Object.assign(sorter.answers, { sketch: ['personal', 'Paint a picture'], budget: ['personal', 'Count the money'] });
    await refresh(api);
    expect(filed(await sorted(api))).toMatchObject({ sketch: ['work', 'Paint a picture'], budget: ['personal', 'Count the money'] });
    expect(sorter.asked[1]).toEqual(['budget', 'sketch']);
  });

  it('leaves a skill in Other, for every Bot, until a model answers with a known category and a short summary', async () => {
    const sorter = three();
    sorter.answers = { invoice: ['admin', 'Write an invoice'], recipe: ['personal', 'x'.repeat(81)] };
    const { api } = await startInProcess(makeHome(), sorter);
    expect(filed(await sorted(api))).toEqual({ invoice: ['other', 'Use for invoice'], recipe: ['other', 'Use for recipe'], sketch: ['other', 'Use for sketch'] });
    expect(await usable(api)).toEqual(['invoice', 'recipe', 'sketch']);
    sorter.wrap = () => 'I cannot do that.';
    await refresh(api);
    expect(filed(await sorted(api))).toMatchObject({ invoice: ['other', 'Use for invoice'] });
    sorter.answers = three().answers;
    sorter.wrap = (json) => `Here it is:\n\`\`\`json\n${json}\n\`\`\``;
    await refresh(api);
    expect(filed(await sorted(api))).toMatchObject({ invoice: ['work', 'Write an invoice'], recipe: ['personal', 'Plan a meal'] });
  });

  it('keeps a skill off that waited in Other when the user turned Other off, and still turns on a newer one', async () => {
    const sorter = three();
    const answer = sorter.pause();
    const { api } = await startInProcess(makeHome(), sorter);
    expect((await overview(api)).isSorting).toBe(true);
    await change(api, { kind: 'group', group: 'other', enabled: false });
    answer();
    expect(filed(await sorted(api))).toEqual({ invoice: ['other', 'Write an invoice'], recipe: ['other', 'Plan a meal'], sketch: ['other', 'Draw a picture'] });
    expect(await usable(api)).toEqual([]);
    install('budget');
    Object.assign(sorter.answers, { budget: ['work', 'Count the money'] });
    await refresh(api);
    expect(filed(await sorted(api))).toMatchObject({ budget: ['work', 'Count the money'] });
    expect(await usable(api)).toEqual(['budget']);
  });

  it('does not start another database lookup when a sort finishes after shutdown', async () => {
    const sorter = three();
    const answer = sorter.pause();
    const { api, daemon } = await startInProcess(makeHome(), sorter);
    expect((await overview(api)).isSorting).toBe(true);
    await daemon.stop();
    const lookup = vi.spyOn(SkillAccess.prototype, 'unsorted').mockReturnValue([]);
    try {
      answer();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  it('also sorts a skill that arrives while the model is answering', async () => {
    const sorter = three();
    const answer = sorter.pause();
    Object.assign(sorter.answers, { budget: ['work', 'Count the money'] });
    const { api } = await startInProcess(makeHome(), sorter);
    install('budget');
    await refresh(api);
    answer();
    expect(filed(await sorted(api))).toMatchObject({ invoice: ['work', 'Write an invoice'], budget: ['work', 'Count the money'] });
    expect(sorter.asked).toEqual([['invoice', 'recipe', 'sketch'], ['budget']]);
  });

  it('asks about many skills in several calls, and sends no secret value', async () => {
    for (let index = 100; index < 170; index++) install(`skill-${index}`);
    install('leak', 'Use for super-secret-value');
    const sorter = new Sorter();
    const complete = vi.spyOn(sorter, 'complete');
    const { api } = await startInProcess(makeHome({}, { API: 'super-secret-value' }), sorter);
    await sorted(api);
    expect(sorter.asked.map((slugs) => slugs.length)).toEqual([60, 11]);
    expect(JSON.stringify(complete.mock.calls.map(([request]) => request))).not.toContain('super-secret-value');
  });
});

describe('access', () => {
  it('limits a category to some Bots, and gives them back after the switch was off', async () => {
    const { api } = await startInProcess(makeHome(), three());
    await sorted(api);
    await enlist(api, 'Quill', 'Pip');
    const shown = await change(api, { kind: 'group', group: 'work', bots: [quill] });
    expect(shown.groups.work).toEqual({ enabled: true, bots: [quill] });
    expect(shown.skills[0]).toMatchObject({ slug: 'invoice', enabled: true, bots: [quill] });
    expect(await usable(api, `?botId=${quill}`)).toEqual(['invoice', 'recipe', 'sketch']);
    expect(await usable(api, `?botId=${pip}`)).toEqual(['recipe', 'sketch']);
    expect(await usable(api)).toEqual(['recipe', 'sketch']);
    expect((await api.call<SkillList>('GET', '/v1/skills?allBots=1')).skills[0]).toMatchObject({ slug: 'invoice', bots: [quill] });
    await expect(api.call('GET', `/v1/skills/invoice?botId=${pip}`)).rejects.toThrow('no such skill');

    expect((await change(api, { kind: 'group', group: 'work', enabled: false })).skills[0]).toMatchObject({ enabled: true, state: 'rejected' });
    expect(await usable(api, `?botId=${quill}`)).toEqual(['recipe', 'sketch']);
    await change(api, { kind: 'group', group: 'work', enabled: true });
    expect(await usable(api, `?botId=${quill}`)).toEqual(['invoice', 'recipe', 'sketch']);
    expect(await usable(api, `?botId=${pip}`)).toEqual(['recipe', 'sketch']);
  });

  it('gives a new skill the Bots of its category, and lets one skill differ until the category changes', async () => {
    const sorter = three();
    const { api } = await startInProcess(makeHome(), sorter);
    await sorted(api);
    await enlist(api, 'Quill', 'Pip');
    await change(api, { kind: 'group', group: 'work', bots: [quill] });
    install('budget');
    Object.assign(sorter.answers, { budget: ['work', 'Count the money'] });
    await refresh(api);
    const bots = async () => Object.fromEntries((await sorted(api)).skills.map((skill) => [skill.slug, skill.bots]));
    expect(await bots()).toMatchObject({ budget: [quill], invoice: [quill], recipe: null });
    await change(api, { kind: 'skill', slug: 'budget', bots: null });
    await change(api, { kind: 'skill', slug: 'invoice', category: 'personal' });
    expect(await bots()).toMatchObject({ budget: null, invoice: [quill], recipe: null });
    await change(api, { kind: 'group', group: 'work', bots: [pip] });
    await change(api, { kind: 'group', group: 'personal', bots: null });
    expect(await bots()).toMatchObject({ budget: [pip], invoice: null, recipe: null });
  });

  it('refuses a Bot, a skill or a category that does not exist', async () => {
    const { api } = await startInProcess(makeHome(), three());
    await expect(change(api, { kind: 'group', group: 'work', bots: ['nobody'] })).rejects.toThrow('no longer exists');
    await expect(change(api, { kind: 'skill', slug: 'nothing', enabled: false })).rejects.toThrow('no such skill');
    await expect(change(api, { kind: 'obsidian', slug: 'invoice', enabled: false })).rejects.toThrow('no such skill');
    await expect(api.call('POST', '/v1/pulled-skills/access', { kind: 'group', group: 'school', enabled: false })).rejects.toThrow('400');
  });

  it('tells a running chat at its next message which skills it has now', async () => {
    install('invoice');
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const known = async () => {
      await session.send('hello');
      const segment = (await session.events()).findLast((event) => event.kind === 'segment_started');
      return segment?.kind === 'segment_started' ? segment.system.slice(segment.system.indexOf('Skills when')).split('\n').slice(1) : [];
    };
    expect(await known()).toEqual(['- invoice (invoice, from Claude Code): Use for invoice']);
    await change(api, { kind: 'skill', slug: 'invoice', enabled: false });
    expect(await known()).toEqual(['No skills are saved.']);
    install('recipe');
    await refresh(api);
    expect(await known()).toEqual(['- recipe (recipe, from Claude Code): Use for recipe']);
    await session.send(call('skill_load', { slug: 'invoice' }));
    expect((await session.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('no such skill') });
  });
});

describe('Obsidian', () => {
  const connect = (api: ApiClient, installed: boolean) => api.call('PUT', '/v1/skill-bundles/obsidian', { installed });

  it('turns all seven on, off and on again, stays connected, and keeps that after a restart', async () => {
    const home = makeHome();
    const first = await startInProcess(home);
    await connect(first.api, true);
    expect(await usable(first.api)).toHaveLength(7);
    await change(first.api, { kind: 'obsidian', slug: 'knap', enabled: false });
    expect(await usable(first.api)).not.toContain('knap');
    await change(first.api, { kind: 'group', group: 'obsidian', enabled: false });
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await api.call('GET', '/v1/skills')).toEqual({ skills: [], broken: [], obsidian: true });
    await expect(api.call('GET', '/v1/skills/defuddle')).rejects.toThrow('no such skill');
    await change(api, { kind: 'group', group: 'obsidian', enabled: true });
    expect(await usable(api)).toHaveLength(6);
    writeFileSync(join(home.path, 'skills/.obsidian-bundle'), 'the bundle of an older app');
    expect(await usable(api)).toEqual([]);
    await connect(api, true);
    expect(await usable(api)).toHaveLength(6);
    await connect(api, false);
    await connect(api, true);
    expect(await usable(api)).toHaveLength(7);
  });

  it('keeps an Obsidian skill off when a provider has a copy, and gives the copy back after a disconnect', async () => {
    install('knap');
    const { api } = await startInProcess(makeHome());
    await connect(api, true);
    await change(api, { kind: 'obsidian', slug: 'knap', enabled: false });
    expect(await usable(api)).not.toContain('knap');
    await expect(api.call('GET', '/v1/skills/knap')).rejects.toThrow('no such skill');
    await connect(api, false);
    expect(await api.call('GET', '/v1/skills/knap')).toMatchObject({ provider: 'Claude Code' });
  });
});

it('preserves Bot access when sorting finishes after restricting Other', ({ onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const access = new SkillAccess(db);
  for (const bots of [[], [pip], [quill], [pip, quill]]) {
    for (const category of ['work', 'personal'] as const) {
      const slug = [category, ...bots].join('-');
      access.change({ kind: 'group', group: 'other', bots }, () => true, [slug]);
      const readers = () => [pip, quill].filter(id => access.allowed('provider', id)(slug));
      expect(readers()).toEqual(bots);
      access.file({ slug, description: 'Pending' }, { category, summary: 'Sorted' });
      expect(readers()).toEqual(bots);
    }
  }
});
