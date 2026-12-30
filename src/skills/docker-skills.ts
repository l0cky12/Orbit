import { hash } from 'node:crypto';
import { unzipSync, type Unzipped } from 'fflate';
import { guarded, sendWithoutRedirect, withTimeLimit } from '../mcp/fetch.js';
import docker from './docker.json' with { type: 'json' };
import type { CatalogItem } from './market-catalog.js';
import { SkillError } from './skill-file.js';

export const dockerCatalog = docker.catalog;
const helpers: Record<string, Record<string, string>> = docker.files;
const url = `https://codeload.github.com/docker/skills/zip/${docker.revision}`;
const root = `skills-${docker.revision}/skills/`;
const invalid = () => new SkillError('invalid', 'Could not verify all the Docker skill files. Try downloading again.');

/** Read only the pinned text files. Archive paths never become paths on disk or executable scripts. */
export async function downloadDocker(send: typeof fetch, items: CatalogItem[], signal: AbortSignal) {
  let archive: Uint8Array;
  try {
    const response = await sendWithoutRedirect(send, url, withTimeLimit({ signal }, 30_000));
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Download failed');
    }
    archive = new Uint8Array(await guarded(response).arrayBuffer());
  } catch {
    signal.throwIfAborted();
    throw new SkillError('invalid', 'Could not download Docker skills from GitHub. Check your connection and try again.');
  }
  const wanted = new Set(items.flatMap(({ name }) =>
    ['SKILL.md', ...Object.keys(helpers[name] ?? {})].map((file) => root + name + '/' + file)));
  let files: Unzipped;
  try {
    files = unzipSync(archive, {
      filter: ({ name, originalSize }) => originalSize <= 32_768 && wanted.delete(name),
    });
  } catch {
    throw invalid();
  }
  const read = (slug: string, file: string, checksum: string) => {
    const bytes = files[root + slug + '/' + file];
    if (!bytes || hash('sha256', bytes) !== checksum) throw invalid();
    return Buffer.from(bytes).toString('utf8');
  };
  return new Map(items.map(({ name, sha256 }) => {
    const source = read(name, 'SKILL.md', sha256);
    const references = Object.entries(helpers[name] ?? {}).map(([file, digest]) => [file, read(name, file, digest)] as const);
    return [name, { source, files: new Map(references) }];
  }));
}
