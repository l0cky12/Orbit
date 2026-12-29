// Puts a checked nightly on skydocked.com. The Publish job of .github/workflows/nightly.yml runs it.
// The website reads nightly.json from one release of its public repository, in the format of its releases.json.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SITE = 'l0cky12/Skydocked-site';
const TAG = 'nightly';
const MANIFEST = 'nightly.json';
const BUILT = /^Skydocked Nightly_(\d+\.\d+\.\d+-nightly\.(\d{4})(\d\d)(\d\d)\.\d+)_x64-setup\.exe$/;
const PUBLISHED = /^Skydocked-Nightly_.+_x64-setup\.exe$/;

/** Lists the nightly before this one too, because a page that someone opened earlier still links to it. */
export function manifestOf(built, bytes, published = [], now = new Date()) {
  const parts = BUILT.exec(built);
  if (!parts) throw new Error(`${built} is not the installer of a nightly`);
  const [, version, year, month, day] = parts;
  const file = { kind: 'windows', name: built.replaceAll(' ', '-'), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const before = published.filter((release) => release.version !== version).slice(0, 1);
  return { schemaVersion: 1, generatedAt: now.toISOString(), releases: [{ version, date: `${year}-${month}-${day}`, sections: [], files: [file] }, ...before] };
}

export function outdated(assets, { releases }) {
  const listed = new Set(releases.flatMap(({ files }) => files.map(({ name }) => name)));
  return assets.filter((name) => PUBLISHED.test(name) && !listed.has(name));
}

function publish(folder) {
  if (!process.env.GH_TOKEN) throw new Error('Not on the website. Add the secret SITE_RELEASE_TOKEN as docs/nightly.md describes.');
  const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', SITE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const [installer, ...others] = globSync(`${folder}/**/*-setup.exe`);
  if (!installer || others.length) throw new Error(`${folder} must hold one installer`);

  const releases = JSON.parse(gh('list', '--limit', '100', '--json', 'tagName'));
  if (!releases.some(({ tagName }) => tagName === TAG)) {
    gh('create', TAG, '--prerelease', '--latest=false', '--title', 'Skydocked Nightly', '--notes', 'The newest checked nightly build. Download it from https://www.skydocked.com/download.');
  }
  const assets = JSON.parse(gh('view', TAG, '--json', 'assets')).assets.map(({ name }) => name);
  const published = assets.includes(MANIFEST) ? JSON.parse(gh('download', TAG, '--pattern', MANIFEST, '--output', '-')).releases : [];

  const manifest = manifestOf(basename(installer), readFileSync(installer), published);
  const [{ version, files: [{ name, sha256 }] }] = manifest.releases;
  const current = published[0];
  if (assets.includes(name) && current?.version === version && current.files.some(file => file.name === name && file.sha256 === sha256)) {
    console.log(`Already published ${version}`);
  } else {
    const staged = mkdtempSync(join(tmpdir(), 'nightly-'));
    try {
      copyFileSync(installer, join(staged, name));
      writeFileSync(join(staged, MANIFEST), JSON.stringify(manifest, null, 2));

      // The manifest goes last, so the website never offers an installer that is not there yet.
      gh('upload', TAG, join(staged, name), '--clobber');
      gh('upload', TAG, join(staged, MANIFEST), '--clobber');
      console.log(`Published ${version}`);
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }
  }
  for (const old of outdated(assets, manifest)) gh('delete-asset', TAG, old, '--yes');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) publish(process.argv[2]);
