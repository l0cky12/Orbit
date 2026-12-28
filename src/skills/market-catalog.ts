import { hash } from 'node:crypto';
import { z } from 'zod';
import { CatalogRepository } from '../config.js';
import { SignInNeeded } from '../mcp/oauth.js';
import type { GitHubApi } from '../triggers/github.js';
import { parseInstalledSkill, parseSkill, SkillError, SkillSlug } from './skill-file.js';

export const OFFICIAL_CATALOG = 'l0cky12/Orbal-market';
const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const line = (limit: number) => z.string().min(1).max(limit).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u).refine((value) => value === value.trim());
const info = { id: SkillSlug, name: line(80), description: line(300), category: line(48) };
const header = (limit: number) => line(limit).transform((text) => text.replace(/\s+/gu, ' '));
const Item = z.strictObject({ id: SkillSlug, name: header(80), description: header(1024), sha256: checksum });
const Pack = z.strictObject({
  ...info,
  author: line(100),
  source: z.string().max(300).regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[a-f0-9]{40}$/).optional(),
  skills: z.array(Item).min(1).max(64),
});
const Template = z.strictObject({
  ...info,
  name: line(40),
  instructions: z.string().trim().min(1).max(4000),
  shape: z.enum(['pebble', 'clover', 'trefoil', 'petal', 'ripple', 'tile', 'gem', 'drop', 'bean', 'crest', 'nova', 'drift', 'kite']),
  color: z.enum(['white', 'brown', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink', 'grey']),
});

const distinct = (ids: string[]) => new Set(ids).size === ids.length;
const Index = z.strictObject({ version: z.literal(1), packs: z.array(Pack).max(100), templates: z.array(Template).max(100) }).refine(({ packs, templates }) => {
  const slugs = packs.flatMap((pack) => pack.skills.map((skill) => slugOf(pack, skill)));
  return distinct(packs.map(({ id }) => id)) && distinct(templates.map(({ id }) => id)) && distinct(slugs) && slugs.every((slug) => SkillSlug.safeParse(slug).success);
});

export type CatalogItem = z.infer<typeof Item>;
export type PackInfo = z.infer<typeof Pack> & { version: string };
export type Catalog = { repository: string; packs: PackInfo[]; templates: z.infer<typeof Template>[] };
export const slugOf = (pack: { id: string }, skill: { id: string }) => `${pack.id}-${skill.id}`;

const choice = { repository: CatalogRepository, packId: SkillSlug, previous: z.uuid().nullable() };
const selection = {
  skills: z.array(SkillSlug).min(1).max(64).refine(distinct),
  bots: z.array(line(200)).min(1).max(500).refine(distinct).nullable(),
};

export const PackChange = z.discriminatedUnion('kind', [
  z.strictObject({ ...choice, ...selection, kind: z.literal('download'), version: checksum }),
  z.strictObject({ ...choice, ...selection, kind: z.literal('access') }),
  z.strictObject({ ...choice, kind: z.literal('remove') }),
]);
export type PackChange = z.infer<typeof PackChange>;
export const Preview = z.strictObject({ repository: CatalogRepository, packId: SkillSlug, version: checksum, skillId: SkillSlug });

const GitHubFile = z.object({ type: z.literal('file'), encoding: z.literal('base64'), content: z.string().max(750_000) });
const invalid = (message: string) => new SkillError('invalid', message);
type Session = Pick<GitHubApi, 'get' | 'current'>;
const changedAccount = 'Your GitHub connection changed. Refresh the catalog to continue.';

function catalogError(error: unknown, home: boolean) {
  const message = error instanceof Error ? error.message : '';
  if (error instanceof SignInNeeded || message.includes('GitHub is not connected') || /GitHub answered 401/.test(message)) {
    if (home) return invalid('Skydocked Home needs its own GitHub connection to read private catalogs. Your computer’s connection stays on this device.');
    return invalid('Connect GitHub to browse private skill packs and bot templates.');
  }
  if (/GitHub answered 40[34]/.test(message)) return invalid('GitHub could not open this file. Check that your account and the GitHub app can read the private catalog.');
  return invalid('Could not reach the catalog. Check your connection and try again.');
}

/** Cached files must also match the metadata the user just reviewed. */
export function checkedSource(data: string, item: CatalogItem) {
  if (hash('sha256', data) !== item.sha256) throw invalid('The skill changed after you opened the pack. Refresh and review it again.');
  const { name, description, instructions } = parseSkill(data);
  if (!instructions || name !== item.name || description !== item.description || parseInstalledSkill(data, item.id).isForUserOnly) {
    throw invalid('This skill does not match its catalog entry or cannot be used by bots.');
  }
  return data;
}

/** A catalog can name files within its own pack. It cannot supply a host, a branch or an arbitrary download path. */
export class MarketCatalogs {
  readonly #github: () => Session;
  readonly #repositories: string[];
  readonly #home: boolean;
  #session: Session | undefined;
  #catalogs: Catalog[] = [];
  #problems: { repository: string; message: string }[] = [];
  #latest = 0;

  constructor(github: () => Session, additional: string[] = [], { home = false } = {}) {
    this.#github = github;
    this.#home = home;
    this.#repositories = [OFFICIAL_CATALOG, ...additional.map((repo) => CatalogRepository.parse(repo))]
      .filter((repo, index, all) => all.findIndex((other) => other.toLowerCase() === repo.toLowerCase()) === index);
  }

  get snapshot() {
    if (this.#session && !this.#session.current()) {
      return { catalogs: [], problems: this.#repositories.map((repository) => ({ repository, message: changedAccount })) };
    }
    return { catalogs: this.#catalogs, problems: this.#problems };
  }

  async refresh(signal: AbortSignal) {
    signal.throwIfAborted();
    const request = ++this.#latest;
    let api: Session;
    try {
      api = this.#github();
    } catch (error) {
      const { message } = catalogError(error, this.#home);
      this.#session = undefined;
      this.#catalogs = [];
      this.#problems = this.#repositories.map((repository) => ({ repository, message }));
      return;
    }
    const results = await Promise.allSettled(this.#repositories.map((repository) => this.#catalog(api, repository, signal)));
    if (request !== this.#latest || signal.aborted) return;
    this.#session = api;
    this.#catalogs = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    this.#problems = results.flatMap((result, index) => {
      const repository = this.#repositories[index];
      if (result.status === 'fulfilled' || !repository) return [];
      const message = result.reason instanceof SkillError ? result.reason.message : 'Could not refresh this catalog. Check your GitHub connection and try again.';
      return [{ repository, message }];
    });
  }

  find(repository: string, packId: string, version: string): PackInfo {
    const pack = this.snapshot.catalogs.find((entry) => entry.repository === repository)?.packs.find(({ id }) => id === packId);
    if (!pack || pack.version !== version) throw new SkillError('exists', 'The catalog changed. Refresh and review the pack again.');
    return pack;
  }

  async read(repository: string, pack: PackInfo, item: CatalogItem, signal: AbortSignal): Promise<string> {
    if (!this.#session?.current()) throw invalid(changedAccount);
    const data = await this.#file(this.#session, repository, `packs/${pack.id}/${item.id}/SKILL.md`, 131_072, signal);
    return checkedSource(data, item);
  }

  async #catalog(api: Session, repository: string, signal: AbortSignal): Promise<Catalog> {
    const data = await this.#file(api, repository, 'catalog.json', 524_288, signal);
    try {
      const { packs, templates } = Index.parse(JSON.parse(data));
      return { repository, templates, packs: packs.map((pack) => ({ ...pack, version: hash('sha256', JSON.stringify(pack)) })) };
    } catch {
      throw invalid('The catalog index is invalid. Ask its maintainer to check catalog.json.');
    }
  }

  async #file(api: Session, repository: string, path: string, limit: number, signal: AbortSignal) {
    if (!this.#repositories.includes(repository)) throw invalid('Unknown skill catalog.');
    // A GitHub session can last for days. Keep only indexes in the ETag cache, never previewed Markdown.
    const file = await api.get(`/repos/${repository}/contents/${path}`, GitHubFile, signal, { cache: path === 'catalog.json' }).catch((error: unknown) => {
      throw api.current() ? catalogError(error, this.#home) : invalid(changedAccount);
    });
    if (!api.current()) throw invalid(changedAccount);
    const bytes = Buffer.from(file.content, 'base64');
    if (bytes.length > limit) throw invalid('The catalog file is too large.');
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!text.includes('\0')) return text;
    } catch {
      // The same message covers invalid UTF-8 and binary content.
    }
    throw invalid('The catalog file must be UTF-8 text.');
  }
}
