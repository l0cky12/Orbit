import { hash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Db } from '../db.js';
import { ALL_SCOPES, type Scope } from '../memory.js';
import type { Secrets } from '../secrets.js';
import { checkedSource, slugOf, type CatalogItem, type MarketCatalogs, type PackChange, type PackInfo, type Preview } from './market-catalog.js';
import { noSuchSkill, parseSkill, SkillError } from './skill-file.js';
import type { SkillList, SkillSummary } from './skills.js';

type Download = { repository: string; pack: PackInfo; revision: string; skills: string[]; bots: string[] | null };
type Stored = { repository: string; manifest: string; revision: string; selected: string; bots: string };
type Contents = { source: string; files: Map<string, string> };
type PackKey = { repository: string; packId: string };

const unpack = ({ repository, manifest, revision, selected, bots }: Stored): Download => ({
  repository, revision, pack: JSON.parse(manifest), skills: JSON.parse(selected), bots: JSON.parse(bots),
});
const stale = () => new SkillError('exists', 'Someone changed this download. Open the pack again before saving.');
const invalid = (message: string) => new SkillError('invalid', message);
const itemOf = (pack: PackInfo, skillId: string) => {
  const item = pack.skills.find(({ id }) => id === skillId);
  if (!item) throw invalid('Select a skill in this pack.');
  return item;
};
const visible = (download: Pick<Download, 'bots'>, reader: Scope | typeof ALL_SCOPES) =>
  reader === ALL_SCOPES || download.bots === null || (reader !== null && download.bots.includes(reader));

/** Approved text lives in the workspace database, separate from user files and provider installations. */
export class SkillPacks {
  readonly #db: Db;
  readonly #catalogs: MarketCatalogs;
  readonly #secrets: Secrets;

  constructor(db: Db, catalogs: MarketCatalogs, secrets: Secrets) {
    this.#db = db;
    this.#catalogs = catalogs;
    this.#secrets = secrets;
    db.exec(`
      CREATE TABLE IF NOT EXISTS skill_pack_downloads (
        repository TEXT NOT NULL, pack_id TEXT NOT NULL, manifest TEXT NOT NULL, revision TEXT NOT NULL,
        selected TEXT NOT NULL, bots TEXT NOT NULL, PRIMARY KEY (repository, pack_id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS skill_pack_sources (
        slug TEXT PRIMARY KEY, repository TEXT NOT NULL, pack_id TEXT NOT NULL, source TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS skill_pack_files (
        slug TEXT NOT NULL REFERENCES skill_pack_sources(slug) ON DELETE CASCADE,
        name TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (slug, name)
      ) STRICT, WITHOUT ROWID;
    `);
  }

  overview() {
    return this.#secrets.redactDeep({ ...this.#catalogs.snapshot, downloads: this.#downloads() });
  }

  async refresh(signal: AbortSignal) {
    await this.#catalogs.refresh(signal);
    return this.overview();
  }

  async preview({ repository, packId, version, skillId }: z.infer<typeof Preview>, signal: AbortSignal) {
    const old = this.#existing({ repository, packId });
    const cached = old?.pack.version === version && old.skills.includes(skillId);
    const pack = cached ? old.pack : this.#catalogs.find(repository, packId, version);
    const item = itemOf(pack, skillId);
    const archive = cached ? undefined : await this.#catalogs.readArchive(repository, [item], signal);
    const { source } = await this.#source(repository, pack, item, old, signal, archive);
    return { source: this.#secrets.redact(source) };
  }

  async change(change: PackChange, hasBot: (id: string) => boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    const { repository, packId } = change;
    const old = this.#unchanged(change);
    if (change.kind === 'remove') {
      if (!old) throw stale();
      this.#db.transaction(() => this.#remove(change))();
      return this.overview();
    }
    const { bots, skills } = change;
    const checkBots = () => {
      if (bots?.some((id) => !hasBot(id))) throw invalid('A selected bot no longer exists. Check who has access.');
    };
    checkBots();
    const pack = change.kind === 'download' ? this.#catalogs.find(repository, packId, change.version) : old?.pack;
    if (!pack) throw stale();
    if (change.kind === 'access' && skills.some((id) => !old?.skills.includes(id))) throw invalid('Review and download new skills before granting access.');
    const items = skills.map((id) => itemOf(pack, id));
    const archive = change.kind === 'download' ? await this.#catalogs.readArchive(repository, items, signal) : undefined;
    const sources = new Map<string, Contents>();
    // Bound parallel GitHub reads. One failed file leaves the entire previous download in place.
    for (let start = 0; start < items.length; start += 4) {
      signal.throwIfAborted();
      await Promise.all(items.slice(start, start + 4).map(async (item) => {
        sources.set(slugOf(pack, item), await this.#source(repository, pack, item, old, signal, archive));
      }));
    }
    signal.throwIfAborted();
    this.#db.transaction(() => {
      this.#unchanged(change);
      if (change.kind === 'download') this.#catalogs.find(repository, packId, change.version);
      checkBots();
      this.#remove(change);
      const insert = this.#db.prepare('INSERT INTO skill_pack_sources (slug, repository, pack_id, source) VALUES (?, ?, ?, ?)');
      const saveFile = this.#db.prepare('INSERT INTO skill_pack_files (slug, name, content) VALUES (?, ?, ?)');
      const occupied = this.#db.prepare('SELECT 1 FROM skill_pack_sources WHERE slug = ?');
      for (const [slug, { source, files }] of sources) {
        if (occupied.get(slug)) throw new SkillError('exists', `Another pack already provides ${slug}. Remove it before switching catalogs.`);
        insert.run(slug, repository, packId, source);
        for (const [name, content] of files) saveFile.run(slug, name, content);
      }
      this.#db.prepare('INSERT INTO skill_pack_downloads (repository, pack_id, manifest, revision, selected, bots) VALUES (?, ?, ?, ?, ?, ?)')
        .run(repository, packId, JSON.stringify(pack), randomUUID(), JSON.stringify(skills), JSON.stringify(bots));
    })();
    return this.overview();
  }

  revision(reader: Scope) {
    const rows = this.#db.prepare<[], Pick<Stored, 'revision' | 'bots'>>('SELECT revision, bots FROM skill_pack_downloads ORDER BY revision').all();
    const versions = rows.filter(({ bots }) => visible({ bots: JSON.parse(bots) }, reader)).map(({ revision }) => revision);
    return versions.length ? hash('sha256', versions.join(',')) : undefined;
  }

  has(slug: string, reader: Scope) {
    const row = this.#db.prepare<[string], { bots: string }>(
      'SELECT bots FROM skill_pack_sources JOIN skill_pack_downloads USING (repository, pack_id) WHERE slug = ?',
    ).get(slug);
    return !!row && visible({ bots: JSON.parse(row.bots) }, reader);
  }

  list(reader: Scope | typeof ALL_SCOPES): SkillList {
    const skills = this.#downloads().filter((entry) => visible(entry, reader)).flatMap((entry) =>
      entry.skills.map((id) => this.#summary(entry, itemOf(entry.pack, id))),
    );
    return { skills, broken: [] };
  }

  load(slug: string, reader: Scope) {
    const row = this.#db.prepare<[string], Stored & { source: string }>(
      'SELECT repository, manifest, revision, selected, bots, source FROM skill_pack_sources JOIN skill_pack_downloads USING (repository, pack_id) WHERE slug = ?',
    ).get(slug);
    if (!row) throw noSuchSkill();
    const entry = unpack(row);
    if (!visible(entry, reader)) throw noSuchSkill();
    const item = entry.pack.skills.find((candidate) => slugOf(entry.pack, candidate) === slug);
    if (!item || !entry.skills.includes(item.id)) throw noSuchSkill();
    const source = this.#secrets.redact(row.source);
    const files = this.#db.prepare<[string], string>('SELECT name FROM skill_pack_files WHERE slug = ? ORDER BY name').pluck().all(slug);
    return { skill: { ...this.#summary(entry, item), instructions: this.#secrets.redact(parseSkill(row.source).instructions), files }, source };
  }

  readFile(slug: string, file: string, limit: number, reader: Scope) {
    if (!this.has(slug, reader)) throw noSuchSkill();
    const text = this.#db.prepare<[string, string], string>('SELECT content FROM skill_pack_files WHERE slug = ? AND name = ?').pluck().get(slug, file);
    if (text === undefined) throw noSuchSkill();
    const bytes = Buffer.from(text);
    return { bytes: bytes.subarray(0, limit), truncated: bytes.length > limit, pack: true };
  }

  #summary({ repository, pack, bots }: Download, item: CatalogItem): SkillSummary {
    const { name, description } = item;
    return this.#secrets.redactDeep({ slug: slugOf(pack, item), name, description, provider: pack.name, pack: { repository, id: pack.id, bots } });
  }

  #unchanged(change: PackChange) {
    const old = this.#existing(change);
    if ((old?.revision ?? null) !== change.previous) throw stale();
    return old;
  }

  #existing({ repository, packId }: PackKey) {
    const row = this.#db.prepare<[string, string], Stored>('SELECT * FROM skill_pack_downloads WHERE repository = ? AND pack_id = ?').get(repository, packId);
    return row && unpack(row);
  }

  #downloads() {
    return this.#db.prepare<[], Stored>('SELECT * FROM skill_pack_downloads ORDER BY repository, pack_id').all().map(unpack);
  }

  #remove({ repository, packId }: PackKey) {
    this.#db.prepare('DELETE FROM skill_pack_sources WHERE repository = ? AND pack_id = ?').run(repository, packId);
    this.#db.prepare('DELETE FROM skill_pack_downloads WHERE repository = ? AND pack_id = ?').run(repository, packId);
  }

  async #source(repository: string, pack: PackInfo, item: CatalogItem, old: Download | undefined, signal: AbortSignal, archive: Map<string, Contents> | undefined): Promise<Contents> {
    const slug = slugOf(pack, item);
    if (archive) {
      const contents = archive.get(slug);
      if (!contents) throw invalid('Missing skill in download.');
      checkedSource(contents.source, item);
      return contents;
    }
    if (old?.skills.includes(item.id) && itemOf(old.pack, item.id).sha256 === item.sha256) {
      const row = this.#db.prepare<[string, string], { source: string }>('SELECT source FROM skill_pack_sources WHERE repository = ? AND slug = ?').get(repository, slug);
      if (!row) throw stale();
      const files = this.#db.prepare<[string], { name: string; content: string }>('SELECT name, content FROM skill_pack_files WHERE slug = ?').all(slug);
      return { source: checkedSource(row.source, item), files: new Map(files.map(({ name, content }) => [name, content])) };
    }
    return { source: await this.#catalogs.read(repository, pack, item, signal), files: new Map() };
  }
}
