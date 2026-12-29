import { hash, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import type { z } from 'zod';
import { Attachments } from '../src/attachments.js';
import { CatalogRepository, loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { Engine } from '../src/engine.js';
import { EventLog } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { bindAccount } from '../src/home/account.js';
import { createLogger } from '../src/logger.js';
import { McpServers } from '../src/mcp.js';
import { SignInNeeded } from '../src/mcp/oauth.js';
import { GITHUB_URL } from '../src/mcp/presets.js';
import { ALL_SCOPES, MemoryStore } from '../src/memory.js';
import type { ModelRequest } from '../src/provider.js';
import { Routines } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { AvailableSkills } from '../src/skills/available-skills.js';
import { MarketCatalogs, OFFICIAL_CATALOG, PackChange } from '../src/skills/market-catalog.js';
import type { ProviderSkill } from '../src/skills/installed-skills.js';
import { PulledSkillStore } from '../src/skills/pulled-skills.js';
import { SkillAccess } from '../src/skills/skill-access.js';
import { composeSkill } from '../src/skills/skill-file.js';
import { SkillPacks } from '../src/skills/skill-packs.js';
import { renderCatalog, SkillStore } from '../src/skills/skills.js';
import { builtInTools, ToolRegistry } from '../src/tools.js';
import { Workspace } from '../src/workspace.js';
import { Cast, enlist, gate, quietRoom } from './cast.js';
import { call, closeLater, makeHome, startInProcess } from './helpers.js';
import { GITHUB_TOKEN, MockGitHub } from './mock-github.js';
import { MockHttpMcp } from './mock-http-mcp.js';

const repository = OFFICIAL_CATALOG;
const packId = 'editing';
const signal = new AbortController().signal;
const privateOnly = { fetch: async () => new Response(null, { status: 404 }) };
const hasBot = (id: string) => ['ada', 'bo'].includes(id);
const file = (id: string, repo = repository) => `/repos/${repo}/contents/${id === 'catalog' ? 'catalog.json' : 'packs/editing/' + id + '/SKILL.md'}`;
const source = (id: string, instructions: string) => composeSkill({ name: id, description: 'When editing ' + id, instructions });

class CatalogFiles {
  current = () => true;
  readonly files = new Map<string, string>();
  readonly reads: string[] = [];
  readonly fetched: string[] = [];
  beforeRead?: (path: string) => Promise<void>;

  publish(contents: Record<string, string>, repo = repository) {
    const skills = Object.entries(contents).map(([id, body]) => {
      const text = source(id, body);
      this.files.set(file(id, repo), text);
      return { id, name: id, description: 'When editing ' + id, sha256: hash('sha256', text) };
    });
    const packs = [{ id: packId, name: 'Editing', description: 'Write clearly', category: 'Copy desk', author: 'Ana', skills }];
    const templates = [{ id: 'news', name: 'Reporter', description: 'Report the facts.', instructions: 'Check every name.', shape: 'gem', color: 'teal', category: 'Writing' }];
    this.files.set(file('catalog', repo), JSON.stringify({ version: 1, packs, templates }));
  }

  async get<T>(path: string, schema: z.ZodType<T>, event: AbortSignal): Promise<T> {
    this.reads.push(path);
    await this.beforeRead?.(path);
    event.throwIfAborted();
    const text = this.files.get(path);
    if (!text) throw new Error('GitHub answered 404: private');
    const result = schema.parse({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') });
    this.fetched.push(path);
    return result;
  }
}

async function setup(more: string[] = []) {
  const home = makeHome();
  const config = loadConfig(home.path);
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const secrets = new Secrets({});
  const github = new CatalogFiles();
  github.publish({ quotes: 'Check quotes.', dates: 'Check dates.' });
  const catalogs = new MarketCatalogs(() => github, more, privateOnly);
  const packs = new SkillPacks(db, catalogs, secrets);
  const skills = new SkillStore(home.path, secrets);
  const access = new SkillAccess(db);
  const installed: ProviderSkill[] = [];
  const pulled = new PulledSkillStore(access, [{ name: 'Studio', list: async () => ({ skills: installed, broken: [] }) }], secrets, config.outputLimitBytes);
  const install = (slug: string) => {
    installed.push({ slug, id: slug, folder: slug, name: slug, description: `Use for ${slug}`, source: slug, instructions: slug, files: [], readFile: () => Promise.reject(new Error('no file')) });
    return pulled.pull();
  };
  const available = new AvailableSkills(skills, pulled, packs, access);
  const refresh = async () => {
    const result = await packs.refresh(signal);
    const version = result.catalogs[0]?.packs[0]?.version;
    if (!version) throw new Error(JSON.stringify(result.problems));
    return version;
  };
  const version = await refresh();
  const download = { kind: 'download' as const, repository, packId, previous: null, version, skills: ['quotes'], bots: ['ada'] };
  const decide = (request: PackChange) => packs.change(PackChange.parse(request), hasBot, signal);
  return { github, db, home, config, secrets, packs, skills, access, available, install, download, decide, refresh };
}

describe.concurrent('private skill packs', () => {
  it('distinguishes a signed-out GitHub CLI from a network failure and a private repository refusal', async ({ expect }) => {
    const github = new CatalogFiles();
    const catalogs = new MarketCatalogs(() => github, [], privateOnly);
    for (const [error, hint] of [
      [new SignInNeeded('gh is not signed in; run "gh auth login" in a terminal, then reconnect'), /Connect GitHub/],
      [new Error('GitHub answered 401: bad credentials'), /Connect GitHub/],
      [new Error('GitHub answered 404: unavailable'), /read the private catalog/],
      [new Error('network failure'), /Check your connection/],
    ] as const) {
      github.beforeRead = async () => { throw error; };
      await catalogs.refresh(signal);
      expect(catalogs.snapshot.problems[0]?.message).toMatch(hint);
      expect(catalogs.snapshot.catalogs).toEqual([]);
    }
  });

  it('hides an old account’s catalog immediately and retries the connection on refresh', async ({ expect }) => {
    const first = new CatalogFiles();
    const second = new CatalogFiles();
    first.publish({ quotes: 'First account' });
    second.publish({ dates: 'Second account' });
    let active: CatalogFiles | undefined = first;
    first.current = () => active === first;
    const catalogs = new MarketCatalogs(() => {
      if (!active) throw new Error('GitHub is not connected');
      return active;
    }, [], privateOnly);
    await catalogs.refresh(signal);
    const original = catalogs.snapshot.catalogs[0]!.packs[0]!;
    active = undefined;
    expect(catalogs.snapshot.catalogs).toEqual([]);
    expect(() => catalogs.find(repository, packId, original.version)).toThrow('catalog changed');
    await catalogs.refresh(signal);
    expect(catalogs.snapshot.problems[0]?.message).toMatch(/Connect GitHub/);
    active = second;
    await catalogs.refresh(signal);
    expect(catalogs.snapshot.catalogs[0]?.packs[0]?.skills[0]?.id).toBe('dates');
    expect(catalogs.snapshot.problems).toEqual([]);
  });

  it('ignores index and file results received after changing GitHub connections', async ({ expect }) => {
    const { github, packs, download, decide } = await setup();
    github.beforeRead = async () => { github.current = () => false; };
    const request = { repository, packId, version: download.version, skillId: 'quotes' };
    await expect(packs.preview(request, signal)).rejects.toThrow('connection changed');
    github.current = () => true;
    await expect(decide(download)).rejects.toThrow('connection changed');
    expect(packs.overview().downloads).toEqual([]);
    github.current = () => true;
    const result = await packs.refresh(signal);
    expect(result.catalogs).toEqual([]);
    expect(result.problems[0]?.message).toMatch(/connection changed/);
  });

  it('compares skill headers using the same space normalization as the Markdown reader', async ({ expect }) => {
    const { github, refresh, decide, download, packs } = await setup();
    const text = source('quotes', 'Check quotes.').replace('When editing', 'When\u00a0 editing');
    const item = { id: 'quotes', name: 'quotes', description: 'When\u00a0 editing quotes', sha256: hash('sha256', text) };
    const pack = { id: packId, name: 'Editing', description: 'Edit', category: 'Writing', author: 'Ana', skills: [item] };
    github.files.set(file('catalog'), JSON.stringify({ version: 1, packs: [pack], templates: [] }));
    github.files.set(file('quotes'), text);
    await decide({ ...download, version: await refresh() });
    expect(packs.load('editing-quotes', 'ada').skill.description).toBe('When editing quotes');
    for (const separator of ['\u2028', '\u2029']) {
      item.description = 'When' + separator + 'editing quotes';
      github.files.set(file('catalog'), JSON.stringify({ version: 1, packs: [pack], templates: [] }));
      const result = await packs.refresh(signal);
      expect(result.problems[0]?.message).toMatch(/catalog index is invalid/);
      expect(result.catalogs).toEqual([]);
    }
  });

  it('treats a workspace with only a private download as occupied when binding a new account', async ({ expect }) => {
    const { db, home, download, decide, packs } = await setup();
    const approved = (await decide({ ...download, bots: null })).downloads[0]!;
    const account = randomUUID();
    expect(() => bindAccount(home.path, db, account)).toThrow(/empty daemon directory/);
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('Check quotes.');
    await decide({ kind: 'remove', repository, packId, previous: approved.revision });
    expect(() => bindAccount(home.path, db, account)).not.toThrow();
  });

  it('browses metadata only, previews without granting access and pulls only approved files', async ({ expect }) => {
    const { github, packs, home, download, available, decide } = await setup();
    expect(github.reads).toEqual([file('catalog')]);
    expect(packs.overview().catalogs[0]?.templates[0]?.instructions).toBe('Check every name.');
    expect(packs.overview().catalogs[0]?.packs[0]?.category).toBe('Copy desk');
    const preview = await packs.preview({ repository, packId, version: download.version, skillId: 'quotes' }, signal);
    expect(preview.source).toContain('Check quotes.');
    expect((await available.list('ada')).skills).toEqual([]);
    const { downloads } = await decide(download);
    expect(downloads[0]?.skills).toEqual(['quotes']);
    expect(github.reads).not.toContain(file('dates'));
    expect(readdirSync(join(home.path, 'skills'))).toEqual([]);
    expect((await available.list(ALL_SCOPES)).skills[0]?.pack).toEqual({ repository, id: packId, bots: ['ada'] });
    expect(await renderCatalog(available, 'ada')).toContain('editing-quotes');
    expect((await available.load('editing-quotes', 'ada')).source).toBe(preview.source);
    for (const scope of ['bo', null]) {
      expect((await available.list(scope)).skills).toEqual([]);
      expect(await renderCatalog(available, scope)).toBe('No skills are saved.');
      await expect(available.load('editing-quotes', scope)).rejects.toThrow('no such skill');
      await expect(available.readFile('editing-quotes', 'SKILL.md', 100, scope)).rejects.toThrow('no such skill');
    }
    await expect(available.load('editing-dates', 'ada')).rejects.toThrow('no such skill');
  });

  it('keeps approved text after a restart, changes access and removes the pack without GitHub', async ({ expect }) => {
    const { db, packs, github, secrets, decide, download } = await setup();
    const receipt = (await decide({ ...download, bots: null, skills: ['quotes', 'dates'] })).downloads[0]!;
    github.files.clear();
    const offline = new SkillPacks(db, new MarketCatalogs(() => github, [], privateOnly), secrets);
    expect((await offline.refresh(signal)).problems).toHaveLength(1);
    expect(offline.list('new-bot').skills).toHaveLength(2);
    const before = github.reads.length;
    const changed = await offline.change({ ...download, kind: 'access', previous: receipt.revision }, hasBot, signal);
    expect(offline.list('bo').skills).toEqual([]);
    expect(offline.load('editing-quotes', 'ada').skill.instructions).toBe('Check quotes.');
    expect(() => offline.load('editing-dates', 'ada')).toThrow('no such skill');
    await offline.change({ repository, packId, kind: 'remove', previous: changed.downloads[0]!.revision }, hasBot, signal);
    expect(github.reads).toHaveLength(before);
    expect(packs.overview().downloads).toHaveLength(0);
    expect(db.prepare('SELECT * FROM skill_pack_sources').all()).toEqual([]);
  });

  it('keeps the approved version until the reader approves the change and never opts into new skills', async ({ expect }) => {
    const { packs, github, decide, download, refresh } = await setup();
    const old = (await decide(download)).downloads[0]!;
    github.publish({ quotes: 'New guidance', images: 'Add captions' });
    const version = await refresh();
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('Check quotes.');
    await expect(decide({ ...download, previous: old.revision })).rejects.toThrow('catalog changed');
    const next = await decide({ ...download, previous: old.revision, version });
    expect(next.downloads[0]?.skills).toEqual(['quotes']);
    expect(github.reads).not.toContain(file('images'));
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('New guidance');
    await expect(decide({ kind: 'remove', repository, packId, previous: old.revision })).rejects.toThrow('changed this download');
  });

  it('rejects stale content and interrupted transfers without partially replacing the approved version', async ({ expect }) => {
    const { packs, github, decide, download, refresh } = await setup();
    const old = (await decide(download)).downloads[0]!;
    github.publish({ quotes: 'New copy', dates: 'New dates' });
    const request = { ...download, skills: ['quotes', 'dates'], previous: old.revision, version: await refresh() };
    github.files.set(file('dates'), 'Changed while reading');
    await expect(decide(request)).rejects.toThrow('changed after you opened');
    expect(packs.overview().downloads[0]).toEqual(old);
    github.files.set(file('dates'), source('dates', 'New dates'));
    github.fetched.length = 0;
    const abort = new AbortController();
    const reason = new Error('cancelled during the dates download');
    const reading = gate();
    const resume = gate();
    github.beforeRead = async (path) => {
      if (path !== file('dates')) return;
      reading.open();
      await resume.opened;
    };
    const transfer = packs.change(request, hasBot, abort.signal);
    try {
      await reading.opened;
      expect(github.fetched).toEqual([file('quotes')]);
      abort.abort(reason);
    } finally {
      resume.open();
      delete github.beforeRead;
    }
    await expect(transfer).rejects.toBe(reason);
    expect(packs.overview().downloads).toEqual([old]);
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('Check quotes.');
    expect(() => packs.load('editing-dates', 'ada')).toThrow('no such skill');
    expect((await decide(request)).downloads[0]?.skills).toEqual(['quotes', 'dates']);
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('New copy');
    expect(packs.load('editing-dates', 'ada').skill.instructions).toBe('New dates');
  });

  it('rejects a removed bot, invalid selections and a request to grant a new skill through access settings', async ({ expect }) => {
    const { github, download, decide } = await setup();
    for (const change of [{ skills: [] }, { bots: [] }, { bots: ['ada', 'ada'] }, { skills: ['dates', 'dates'] }, { extra: true }]) {
      expect(PackChange.safeParse({ ...download, ...change }).success).toBe(false);
    }
    await expect(decide({ ...download, bots: ['missing'] })).rejects.toThrow('no longer exists');
    await expect(decide({ ...download, skills: ['alien'] })).rejects.toThrow('in this pack');
    expect(github.reads).toHaveLength(1);
    const previous = (await decide(download)).downloads[0]!.revision;
    await expect(decide({ kind: 'access', repository, packId, previous, skills: ['dates'], bots: null })).rejects.toThrow('download new skills');
    expect(github.reads).not.toContain(file('dates'));
  });

  it('does not restore access if the user removes a pack while a download is in flight', async ({ expect }) => {
    const { packs, github, download, decide } = await setup();
    const previous = (await decide(download)).downloads[0]!.revision;
    const reading = gate();
    const resume = gate();
    github.beforeRead = async () => {
      reading.open();
      await resume.opened;
    };
    const pending = decide({ ...download, previous, skills: ['quotes', 'dates'] });
    await reading.opened;
    await decide({ kind: 'remove', repository, packId, previous });
    resume.open();
    await expect(pending).rejects.toThrow('changed this download');
    expect(packs.list(ALL_SCOPES).skills).toEqual([]);
  });

  it('requires a fresh review if a different index arrives during a download', async ({ expect }) => {
    const { packs, github, download, decide, refresh } = await setup();
    const reading = gate();
    const resume = gate();
    github.beforeRead = async (path) => {
      if (path !== file('quotes')) return;
      reading.open();
      await resume.opened;
    };
    const pending = decide(download);
    await reading.opened;
    github.publish({ quotes: 'Check quotes.', dates: 'New dates.' });
    await refresh();
    resume.open();
    await expect(pending).rejects.toThrow('catalog changed');
    expect(packs.list(ALL_SCOPES).skills).toEqual([]);
  });

  it('verifies the review text even when reusing a previously approved file', async ({ expect }) => {
    const { packs, github, download, decide, refresh } = await setup();
    const saved = (await decide(download)).downloads[0]!;
    github.files.set(file('catalog'), github.files.get(file('catalog'))!.replace('When editing quotes', 'When writing recipes'));
    const version = await refresh();
    const before = github.reads.length;
    await expect(decide({ ...download, version, previous: saved.revision })).rejects.toThrow('does not match');
    await expect(packs.preview({ repository, packId, version, skillId: 'quotes' }, signal)).rejects.toThrow('does not match');
    await expect(packs.preview({ repository, packId, version: saved.pack.version, skillId: 'dates' }, signal)).rejects.toThrow('catalog changed');
    expect(github.reads.length).toBe(before);
    expect(packs.overview().downloads).toEqual([saved]);
  });

  it('ignores a late failing refresh when a more recent refresh has succeeded', async ({ expect }) => {
    const { packs, github, refresh } = await setup();
    const reading = gate();
    const resume = gate();
    github.beforeRead = async () => {
      reading.open();
      await resume.opened;
      throw new Error('disconnected');
    };
    const pending = packs.refresh(signal);
    await reading.opened;
    delete github.beforeRead;
    github.publish({ dates: 'Use the latest version.' });
    const version = await refresh();
    resume.open();
    const result = await pending;
    expect(result.problems).toEqual([]);
    expect(result.catalogs[0]?.packs[0]?.version).toBe(version);
  });

  it('keeps user files separate, including when a user skill shadows the pack', async ({ expect }) => {
    const { skills, decide, available, download } = await setup();
    await skills.save('editing-quotes', { name: 'My quotes', description: 'Mine', instructions: 'Original guidance' });
    const previous = (await decide(download)).downloads[0]!.revision;
    expect((await available.list('ada')).skills.map(({ name }) => name)).toEqual(['My quotes']);
    expect((await available.load('editing-quotes', 'ada')).skill.instructions).toBe('Original guidance');
    await decide({ kind: 'remove', repository, packId, previous });
    expect((await skills.load('editing-quotes')).skill.instructions).toBe('Original guidance');
  });

  it('resolves matching provider slugs and helper files for each bot separately', async ({ expect }) => {
    const { skills, packs, download, decide, access, secrets, config } = await setup();
    const slug = 'editing-quotes';
    const provider = {
      name: 'Studio',
      list: async () => ({
        broken: [],
        skills: [{
          slug, id: 'studio-quotes', folder: slug, name: 'Studio quotes', description: 'House style',
          source: 'Studio notes', instructions: 'Use the house style.', files: ['house.md'],
          readFile: async () => ({ bytes: Buffer.from('Studio helper'), truncated: false }),
        }],
      }),
    };
    const pulled = new PulledSkillStore(access, [provider], secrets, config.outputLimitBytes);
    await pulled.pull();
    const available = new AvailableSkills(skills, pulled, packs, access);
    const { downloads } = await decide(download);
    const names = async (bot: string | typeof ALL_SCOPES) => (await available.list(bot)).skills.map(({ name }) => name);
    expect(await names(ALL_SCOPES)).toEqual(['quotes', 'Studio quotes']);
    expect(await names('ada')).toEqual(['quotes']);
    expect(await names('bo')).toEqual(['Studio quotes']);
    expect((await available.load(slug, 'ada')).source).toContain('Check quotes.');
    expect((await available.load(slug, 'bo')).source).toBe('Studio notes');
    await expect(available.readFile(slug, 'house.md', 100, 'ada')).rejects.toThrow('no such skill');
    expect((await available.readFile(slug, 'house.md', 100, 'bo')).bytes.toString()).toBe('Studio helper');
    await decide({ kind: 'access', repository, packId, previous: downloads[0]!.revision, skills: ['quotes'], bots: null });
    expect(await names(ALL_SCOPES)).toEqual(['quotes']);
    expect(await names('bo')).toEqual(['quotes']);
  });

  it('isolates malformed catalogs and prevents cross-catalog replacements', async ({ expect }) => {
    const other = 'company/collections';
    const { github, decide, download, packs } = await setup([repository.toLowerCase(), other]);
    expect(github.reads).toHaveLength(2);
    github.files.set(file('catalog', other), '{"version":1,"packs":[],"templates":[{"permissions":["all"]}]}');
    const bad = await packs.refresh(signal);
    expect(bad.catalogs).toHaveLength(1);
    expect(bad.problems[0]?.repository).toBe(other);
    github.publish({ quotes: 'A second publisher' }, other);
    const second = (await packs.refresh(signal)).catalogs[1]!;
    await decide(download);
    await expect(decide({ ...download, repository: other, version: second.packs[0]!.version })).rejects.toThrow('already provides');
    expect(packs.load('editing-quotes', 'ada').skill.instructions).toBe('Check quotes.');
    for (const value of ['bad/repo/other', 'user/..', 'file:///tmp', 'company/name?ref=dev']) {
      expect(CatalogRepository.safeParse(value).success).toBe(false);
    }
  });
});

it('reads a public pack signed out and applies only approved, complete downloads', async ({ expect, onTestFinished }) => {
  const files = new CatalogFiles();
  files.publish({ quotes: 'Check quotes.', dates: 'Check dates.' });
  const send = fetch;
  let offline = false;
  const raw = `https://raw.githubusercontent.com/${repository}/HEAD/`;
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    const address = String(url);
    if (!address.startsWith(raw)) return send(url, init);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(init?.redirect).toBe('manual');
    if (offline) return Promise.reject(new Error('network failure'));
    const body = files.files.get(`/repos/${repository}/contents/${address.slice(raw.length)}`);
    return Promise.resolve(new Response(body ?? null, { status: body === undefined ? 404 : 200 }));
  });
  onTestFinished(() => { mock.mockRestore(); });
  const { api } = await startInProcess(makeHome(), new FakeProvider());
  await enlist(api, 'Ada', 'Bo');
  const personal = { name: 'My notes', description: 'A personal skill.', instructions: 'Read my notes.' };
  await api.call('PUT', '/v1/skills/my-notes', personal);
  const route = '/v1/skill-packs';
  type Overview = ReturnType<SkillPacks['overview']>;
  const refresh = () => api.call<Overview>('POST', route + '/refresh', {});
  const decide = (change: PackChange) => api.call<Overview>('POST', route + '/decision', change);
  const list = () => api.call<Overview>('GET', route);
  const index = await refresh();
  expect(index.problems).toEqual([]);
  const pack = index.catalogs[0]!.packs[0]!;
  const preview = { repository, packId, version: pack.version, skillId: 'quotes' };
  expect(await api.call('POST', route + '/preview', preview)).toEqual({ source: source('quotes', 'Check quotes.') });
  expect((await list()).downloads).toEqual([]);
  const decision = { kind: 'download' as const, repository, packId, previous: null, version: pack.version,
    skills: pack.skills.map(({ id }) => id), bots: null };

  files.files.set(file('dates'), source('dates', 'Unreviewed instructions.'));
  await expect(decide(decision)).rejects.toThrow('skill changed');
  expect((await list()).downloads).toEqual([]);
  files.files.delete(file('dates'));
  await expect(decide(decision)).rejects.toThrow('file is unavailable');
  expect((await list()).downloads).toEqual([]);
  files.files.set(file('dates'), source('dates', 'Check dates.'));

  const { downloads: [installed] } = await decide(decision);
  for (const id of ['bot-ada', 'bot-bo']) {
    const { skills } = await api.call<{ skills: { slug: string }[] }>('GET', `/v1/skills?botId=${id}`);
    expect(skills.map(({ slug }) => slug).sort()).toEqual(['editing-dates', 'editing-quotes', 'my-notes']);
  }

  files.publish({ quotes: 'Changed quotes.', dates: 'Check dates.' });
  const updated = await refresh();
  expect(updated.catalogs[0]!.packs[0]!.version).not.toBe(pack.version);
  expect(updated.downloads).toEqual([installed]);
  expect(await api.call('GET', '/v1/skills/editing-quotes?botId=bot-bo')).toMatchObject({ instructions: 'Check quotes.' });

  offline = true;
  expect(await refresh()).toMatchObject({ catalogs: [], downloads: [installed], problems: [{ repository }] });
  expect(await api.call('POST', route + '/preview', preview)).toEqual({ source: source('quotes', 'Check quotes.') });
  expect((await decide({ kind: 'remove', repository, packId, previous: installed!.revision })).downloads).toEqual([]);
  expect(await api.call('GET', '/v1/skills?botId=bot-bo')).toMatchObject({ skills: [{ slug: 'my-notes', name: personal.name }] });
});

it('uses the connected GitHub account for downloads and enforces bot access after disconnect', async ({ expect, onTestFinished }) => {
  const rest = await MockGitHub.start();
  const mcp = await MockHttpMcp.start({ wanted: { header: 'Authorization', value: 'Bearer ' + GITHUB_TOKEN } });
  const send = fetch;
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    if (String(url).startsWith('https://raw.githubusercontent.com/')) return Promise.resolve(new Response(null, { status: 404 }));
    if (String(url) === GITHUB_URL) return send(mcp.url, init);
    if (String(url).startsWith(rest.url + '/')) return send(url, init);
    throw new Error('Unexpected network request');
  });
  onTestFinished(() => { mock.mockRestore(); });
  const files = new CatalogFiles();
  files.publish({ quotes: 'Check quotes.', dates: 'Check dates.' });
  for (const [path, text] of files.files) rest.answers[path] = { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') };

  const provider = new Cast(({ results }) => results.length ? 'Finished.' : { tool: 'skill_load', input: { slug: 'editing-quotes' } });
  const { api } = await startInProcess(makeHome(), provider, { githubUrl: rest.url });
  await enlist(api, 'Ada', 'Bo');
  const route = '/v1/skill-packs';
  type Overview = ReturnType<SkillPacks['overview']>;
  const refresh = () => api.call<Overview>('POST', route + '/refresh', {});
  expect((await refresh()).problems[0]?.message).toContain('Connect GitHub');
  expect(rest.requests).toEqual([]);
  await api.call('POST', '/v1/connectors', { preset: 'github', values: { token: GITHUB_TOKEN } });
  const index = await refresh();
  const version = index.catalogs[0]!.packs[0]!.version;
  expect((await refresh()).catalogs).toEqual(index.catalogs);
  const preview = { repository, packId, version, skillId: 'quotes' };
  expect(await api.call('POST', route + '/preview', preview)).toMatchObject({ source: source('quotes', 'Check quotes.') });
  const decision = { kind: 'download', repository, packId, previous: null, version, skills: ['quotes'], bots: ['bot-ada'] };
  await expect(api.call('POST', route + '/decision', { ...decision, bots: ['missing'] })).rejects.toThrow(/no longer exists/);
  const approved = await api.call<Overview>('POST', route + '/decision', decision);
  // Only the index can be served from the connection cache. Preview text is disposable.
  expect(rest.requests).toEqual([
    { path: file('catalog'), status: 200 }, { path: file('catalog'), status: 304 },
    { path: file('quotes'), status: 200 }, { path: file('quotes'), status: 200 },
  ]);
  expect(JSON.stringify(approved)).not.toContain(GITHUB_TOKEN);
  await api.call('DELETE', '/v1/connectors/github');
  expect(await api.call('GET', route)).toMatchObject({ catalogs: [], downloads: approved.downloads });
  expect(await api.call('GET', '/v1/skills?botId=bot-bo')).toMatchObject({ skills: [] });
  await expect(api.call('GET', '/v1/skills/editing-quotes?botId=bot-bo')).rejects.toThrow(/no such skill/);
  expect(await api.call('GET', '/v1/skills/editing-quotes?botId=bot-ada')).toMatchObject({ instructions: 'Check quotes.' });

  const { room } = await api.call<{ room: { id: string } }>('POST', '/v1/rooms', { title: 'Proofread', members: ['bot-ada', 'bot-bo'] });
  await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Ada and @Bo, check these notes.' });
  await quietRoom(api, room.id);
  const response = (name: string) => provider.scenes.find(({ who, results }) => who === name && results.length);
  expect(response('Ada')?.request.system).toContain('editing-quotes');
  expect(response('Ada')?.results[0]).toContain('Check quotes.');
  expect(response('Bo')?.request.system).not.toContain('editing-quotes');
  expect(response('Bo')?.results[0]).toContain('no such skill');

  const remove = { kind: 'remove', repository, packId, previous: approved.downloads[0]!.revision };
  expect(await api.call('POST', route + '/decision', remove)).toMatchObject({ downloads: [] });
  expect(rest.requests).toHaveLength(4);
});

// FakeProvider quotes its last tool result in the chat. Access changes affect tool results, not past replies.
function toolResults({ messages }: ModelRequest) {
  return messages.flatMap((message) => message.role === 'user'
    ? message.content.flatMap((part) => part.type === 'tool_result' ? [part.content] : [])
    : []).join('\n');
}

async function engineWithPacks() {
  const { db, config, secrets, skills, available, install, download, decide } = await setup();
  const log = new EventLog(db, secrets);
  const memory = new MemoryStore(db, secrets, 8000);
  const logger = createLogger(secrets.redactDeep);
  const workspace = new Workspace(config.workspace);
  const builtin = builtInTools({ config, skills, availableSkills: available, workspace, memory, secrets, canRunCommands: false });
  const mcp = new McpServers({ config, secrets, log: logger, wasApproved: () => false });
  const tools = new ToolRegistry(builtin, mcp);
  const provider = new FakeProvider();
  const engine = new Engine({ log, memory, skills: available, tools, providers: { configured: 'fake', resolve: () => provider }, sharing: { refused: () => null, holdsGoogleData: () => false }, attachments: new Attachments(workspace), secrets, limits: config, logger });
  const routines = new Routines({ db, engine, secrets, logger });
  const completed = (id: string) => new Promise<void>((resolve) => {
    const unsubscribe = log.subscribe((changed) => {
      if (changed !== id || log.read(id).at(-1)?.kind !== 'turn_ended') return;
      unsubscribe();
      resolve();
    });
  });
  return { engine, provider, log, routines, install, download, decide, config, memory, completed };
}

it('uses the routine owner for skill access without granting access to private memories', async ({ expect }) => {
  const { engine, provider, routines, download, decide, memory, completed } = await engineWithPacks();
  const prompt = [call('skill_list', {}), call('skill_load', { slug: 'editing-quotes' }), call('memory_recall', { query: 'cinnamon' })].join('\n');
  const now = new Date('2030-01-01T00:00:00Z');
  const run = async (botId: string | undefined, mode: 'scheduled' | 'event' | 'manual') => {
    const routine = routines.create({ title: 'Review', botId, prompt, schedule: { kind: 'interval', everySeconds: 600 } }, now);
    if (mode === 'scheduled') routines.tick(new Date(routine.nextRunAt!));
    else routines.runNow(routine.id, now, mode === 'event' ? { runId: randomUUID(), receivedAt: now.toISOString(), text: 'New message' } : undefined);
    const id = routines.runs(routine.id)[0]!.sessionId;
    await completed(id);
    const request = provider.requests.at(-1)!;
    expect(JSON.stringify(request)).not.toContain('Cinnamon rolls');
    expect(JSON.stringify(request.messages)).toContain('no saved fact matches');
    return { system: request.system, results: toolResults(request) };
  };
  try {
    memory.save({ text: 'Cinnamon rolls for breakfast' }, { sessionId: 'test', callId: 'test', scope: 'ada' });
    await decide(download);
    for (const mode of ['scheduled', 'event', 'manual'] as const) {
      const allowed = await run('ada', mode);
      expect(allowed.system).toContain('editing-quotes');
      expect(allowed.results).toContain('editing-quotes');
      expect(allowed.results).toContain('Check quotes.');
    }
    for (const owner of ['bo', undefined]) {
      const denied = await run(owner, 'event');
      expect(denied.system).not.toContain('editing-quotes');
      expect(denied.results).not.toContain('editing-quotes');
      expect(denied.results).toContain('no such skill');
    }
  } finally {
    await engine.stop();
  }
});

it('restores a desktop routine owner once and never overwrites an existing assignment', async ({ expect }) => {
  const { engine, routines, decide, download, completed, provider } = await engineWithPacks();
  try {
    const draft = { title: 'Review', prompt: call('skill_list', {}), schedule: { kind: 'interval', everySeconds: 600 } as const };
    const old = routines.create(draft);
    const owned = routines.create({ ...draft, botId: 'bo' });
    const mappings = [old.id, owned.id, randomUUID()].map((routineId) => ({ routineId, botId: 'ada' }));
    expect(routines.restoreOwners(mappings)).toBe(1);
    expect(routines.restoreOwners(mappings)).toBe(0);
    expect(routines.get(owned.id)?.botId).toBe('bo');
    expect(routines.get(old.id)?.botId).toBe('ada');
    await decide(download);
    routines.runNow(old.id);
    await completed(routines.runs(old.id)[0]!.sessionId);
    expect(provider.requests.at(-1)?.system).toContain('editing-quotes');
  } finally {
    await engine.stop();
  }
});

it('checks the acting bot and current approval on every turn, including after a summary', async ({ expect }) => {
  const { engine, provider, install, download, decide, config, completed } = await engineWithPacks();
  const session = engine.createSession('Drafts');
  async function send(id: string, bot: string, message: string) {
    const result = engine.post(id, message, undefined, undefined, { id: bot, instructions: '' });
    if (result !== 'started') throw new Error(result);
    await completed(id);
    return provider.requests.at(-1)!;
  }
  try {
    expect((await send(session, 'ada', 'First task')).system).not.toContain('editing-quotes');
    const previous = (await decide(download)).downloads[0]!.revision;
    expect((await send(session, 'ada', 'Second task')).system).toContain('editing-quotes');
    const other = engine.createSession('Another editor');
    const denied = await send(other, 'bo', call('skill_load', { slug: 'editing-quotes' }));
    expect(denied.system).not.toContain('editing-quotes');
    expect(JSON.stringify(denied.messages)).toContain('no such skill');
    expect(JSON.stringify(denied.messages)).not.toContain('Check quotes.');
    const list = await send(other, 'bo', call('skill_list', {}));
    expect(JSON.stringify(list.messages.at(-1))).not.toContain('editing-quotes');
    const read = await send(session, 'ada', call('skill_load', { slug: 'editing-quotes' }));
    expect(JSON.stringify(read.messages.at(-1))).toContain('Check quotes.');
    await install('drawing');
    const informed = await send(session, 'ada', 'Go on.');
    expect(informed.system).toContain('Use for drawing');
    expect(toolResults(informed)).toContain('Check quotes.');
    let moved = await decide({ kind: 'access', repository, packId, previous, skills: ['quotes'], bots: ['bo'] });
    const reassigned = await send(session, 'ada', 'Continue this task.');
    expect(reassigned.system).not.toContain('editing-quotes');
    expect(toolResults(reassigned)).toContain('Previous skill result omitted');
    expect(toolResults(reassigned)).not.toContain('Check quotes.');

    const picked = engine.createSession('Picked skill');
    expect(engine.post(picked, 'Tidy this.', undefined, undefined, { id: 'bo', instructions: '' }, undefined, undefined, 'editing-quotes')).toBe('started');
    await completed(picked);
    expect(JSON.stringify(provider.requests.at(-1)?.messages)).toContain('Check quotes.');
    const away = await decide({ kind: 'access', repository, packId, previous: moved.downloads[0]!.revision, skills: ['quotes'], bots: ['ada'] });
    expect(JSON.stringify((await send(picked, 'bo', 'Continue.')).messages)).not.toContain('Check quotes.');
    moved = await decide({ kind: 'access', repository, packId, previous: away.downloads[0]!.revision, skills: ['quotes'], bots: ['bo'] });

    const long = engine.createSession('Long task');
    await send(long, 'bo', call('skill_load', { slug: 'editing-quotes' }));
    config.compactAtTokens = 1;
    const before = provider.requests.length;
    await send(long, 'bo', 'Continue after a summary.');
    const summary = provider.requests.slice(before).find((request) => !request.allowTools);
    expect(summary).toBeDefined();
    expect(summary?.system).not.toContain('editing-quotes');
    expect(toolResults(summary!)).toContain('Previous skill result omitted');
    expect(toolResults(summary!)).not.toContain('Check quotes.');
    config.compactAtTokens = 150_000;
    const granted = await send(other, 'bo', call('skill_load', { slug: 'editing-quotes' }));
    expect(JSON.stringify(granted.messages.at(-1))).toContain('Check quotes.');
    await decide({ kind: 'remove', repository, packId, previous: moved.downloads[0]!.revision });
    const revoked = await send(other, 'bo', call('skill_load', { slug: 'editing-quotes' }));
    expect(revoked.system).not.toContain('editing-quotes');
    expect(JSON.stringify(revoked.messages.at(-1))).toContain('no such skill');
    expect(toolResults(revoked)).toContain('Previous skill result omitted');
    expect(toolResults(revoked)).not.toContain('Check quotes.');
  } finally {
    await engine.stop();
  }
});
