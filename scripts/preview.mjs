// The release workflow runs this on main. Never take a build ref or a signing target from a pull request.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readChanges, stepsIn } from './nightly.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const repo = 'l0cky12/Skydocked';
const stable = process.env.STABLE === 'true';
const windows = Boolean(process.env.NIGHTLY_NUMBER);
const manifestName = windows ? 'windows.json' : 'latest.json';
const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', repo], { stdio: 'inherit' });
const { GITHUB_OUTPUT, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, GH_TOKEN } = process.env;

async function api(path, optional = false) {
  const result = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  if (optional && result.status === 404) return null;
  if (!result.ok) throw new Error(`GitHub returned ${result.status} for ${path}`);
  return result.json();
}

export function selectRevision(history, previous, ci, desktop) {
  // A failed, cancelled or unfinished rerun supersedes an older success.
  const status = (runs, sha) => runs.find((run) => run.head_sha === sha)?.conclusion;
  for (const sha of history) {
    if (sha === previous) return null;
    if (status(ci, sha) !== 'success') continue;
    const native = status(desktop, sha);
    if (native === undefined || native === 'success') return sha;
  }
  return null;
}

export function previewVersion(cargo, run, attempt) {
  const match = /^version = "(\d+)\.(\d+)\.(\d+)"$/m.exec(cargo);
  if (!match || ![run, attempt].every((n) => /^[1-9]\d*$/.test(n))) throw new Error('Missing release version or run number');
  // "nightly" sorts below "preview" in SemVer. Keep existing 0.2.1 previews upgradeable.
  const suffix = match[0] === 'version = "0.2.0"' ? 'rolling.nightly' : 'nightly';
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}-${suffix}.${run}.${attempt}`;
}

export function changeGuide(change, pr) {
  const body = pr?.merged_at && pr.base.ref === 'main' && pr.merge_commit_sha === change.sha
    ? (pr.body ?? '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '') : '';
  const section = (name) => new RegExp(`^##[ \\t]+${name}[ \\t]*$([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, 'im').exec(body)?.[1].trim() ?? '';
  const summary = section('What changes').split('\n')[0].replace(/^[-*] +/, '');
  const title = summary && summary.length <= 180 ? summary : change.title;
  const steps = stepsIn(body).slice(0, 10).map((step) => step.slice(0, 600));
  const prompt = section('Test prompt');
  const expected = section('Expected result');
  return {
    sha: change.sha, title: title.slice(0, 240), steps,
    prompt: prompt.length <= 2000 ? prompt : '', expected: expected.slice(0, 800),
    internal: /^internal only$/i.test(summary),
  };
}

async function previousRelease(file = manifestName) {
  const release = await api('releases/tags/nightly', true);
  if (!release) return null;
  if (!release.prerelease) throw new Error('Refusing to change a stable release');
  const latest = release.assets.find((asset) => asset.name === file);
  if (!latest) return null;
  const response = await fetch(latest.url, { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/octet-stream' } });
  if (!response.ok) throw new Error('Cannot read the current Nightly manifest');
  const previous = await response.json();
  if (!/^[0-9a-f]{40}$/.test(previous.revision)) throw new Error('Missing Nightly revision');
  return previous;
}

async function plan() {
  if (stable && process.env.NIGHTLY === 'true') throw new Error('Choose just one release channel');
  const runs = async (workflow) => (await api(`actions/workflows/${workflow}.yml/runs?event=push&branch=main&per_page=100`)).workflow_runs;
  const [ci, desktop, previous] = await Promise.all([runs('ci'), runs('desktop'), stable ? null : previousRelease()]);
  const history = git('rev-list', '--first-parent', 'HEAD').split('\n');
  if (previous && !history.includes(previous.revision)) throw new Error('Nightly history diverged from main');
  const sha = selectRevision(history, previous?.revision, ci, desktop);
  if (stable && sha !== history[0]) throw new Error('Stable requires passing checks on the exact main revision');
  if (!sha) return console.log('No new tested revision.');
  if (!git('ls-tree', '--name-only', sha, 'scripts/sign-updates.sh')) return console.log('Waiting for the first tested release workflow commit.');
  const cargo = git('show', `${sha}:src-tauri/Cargo.toml`);
  const version = stable ? /^version = "(\d+\.\d+\.\d+)"$/m.exec(cargo)?.[1] : previewVersion(cargo, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT);
  if (!version) throw new Error('Missing release version');
  if (stable) await checkStable(version);
  if (previous && previous.run >= Number(GITHUB_RUN_NUMBER)) throw new Error('A newer run has already published');
  appendFileSync(GITHUB_OUTPUT, `sha=${sha}\nversion=${version}\nprevious=${previous?.revision ?? ''}\n`);
}

async function guide() {
  const changes = readChanges(git('log', '-500', '--first-parent', '--format=%H%x09%s%x09%b%x00'));
  const pulls = new Map();
  for (let page = 1; page <= 6; page++) {
    const batch = await api(`pulls?state=closed&base=main&per_page=100&page=${page}`);
    for (const pr of batch) pulls.set(pr.number, pr);
    if (batch.length < 100) break;
  }
  const entries = changes.map((change) => changeGuide(change, pulls.get(change.number)));
  const end = entries.findIndex(({ sha }) => sha === process.env.PREVIOUS);
  const recent = entries.slice(0, end < 0 ? 10 : end).filter((entry) => !entry.internal);
  console.log(`${recent.length} changes, ${recent.filter((entry) => !entry.steps.length).length} without test steps.`);
  writeFileSync('app/src/native/preview-guide.json', JSON.stringify({ revision: changes[0].sha, changes: entries }));
  writeFileSync('artifacts/packages/notes.txt', recent.map(({ title }) => `• ${title}`).join('\n') || 'Maintenance update');
}

export function newerStable(version, latest) {
  if (![version, latest].every((v) => /^\d+\.\d+\.\d+$/.test(v))) return false;
  return version.localeCompare(latest, 'en', { numeric: true }) > 0;
}

async function checkStable(version) {
  const latest = await api('releases/latest', true);
  if (latest && !newerStable(version, latest.tag_name.replace(/^v/, ''))) throw new Error('Bump the stable version before releasing');
  if (await api(`git/ref/tags/v${version}`, true)) throw new Error('Stable tag already exists');
}

export function packagesFor(version, channel, platform) {
  const files = {};
  if (platform === 'linux' || channel === 'stable') files['linux-x86_64-appimage'] = `Skydocked-${version}-x86_64.AppImage`;
  if (platform === 'windows' || channel === 'stable') files['windows-x86_64'] = `Skydocked-${version}-x64-setup.exe`;
  return files;
}

async function publish() {
  const { VERSION: version, REVISION: revision, PREVIOUS } = process.env;
  const tag = stable ? `v${version}` : 'nightly';
  const files = packagesFor(version, stable ? 'stable' : 'nightly', windows ? 'windows' : 'linux');
  const assets = [];
  const platforms = {};
  for (const [target, name] of Object.entries(files)) {
    const signature = readFileSync(`updater/${name}.sig`, 'utf8').trim();
    if (!signature) throw new Error('Missing signature');
    assets.push(`updater/${name}`, `updater/${name}.sig`);
    platforms[target] = { url: `https://github.com/${repo}/releases/download/${tag}/${name}`, signature };
  }
  const manifest = `updater/${manifestName}`;
  const notes = windows ? `Windows Nightly ${process.env.NIGHTLY_NUMBER}` : readFileSync('updater/notes.txt', 'utf8');
  writeFileSync(manifest, JSON.stringify({
    version, revision, run: Number(GITHUB_RUN_NUMBER), pub_date: new Date().toISOString(), notes, platforms,
  }, null, 2));
  if (stable) {
    await checkStable(version);
    gh('create', tag, '--target', revision, '--title', `Skydocked ${version} (Stable)`, '--generate-notes', '--draft', ...assets, manifest);
    return;
  }
  const current = await previousRelease();
  if (current?.run >= Number(GITHUB_RUN_NUMBER)) throw new Error('A newer run has already published');
  if (!windows && (current?.revision ?? '') !== PREVIOUS) throw new Error('Nightly changed while building');
  if (!await api('releases/tags/nightly', true)) {
    try {
      gh('create', tag, '--target', revision, '--prerelease', '--latest=false', '--title', 'Skydocked Nightly',
        '--notes', 'Early builds for Linux and Windows. See latest.json for the Linux AppImage and windows.json for the Windows installer.');
    } catch (error) {
      // The other platform may have created the shared release concurrently.
      if (!(await api('releases/tags/nightly', true))?.prerelease) throw error;
    }
  }
  gh('upload', tag, ...assets);
  gh('upload', tag, manifest, '--clobber');
  // Older Preview clients still check this URL. Point them at the signed Nightly image.
  if (!windows && (await api('releases/tags/preview', true))?.prerelease) gh('upload', 'preview', manifest, '--clobber');
  const notesLines = ['Early builds can have bugs. Back up your chats before testing.', ''];
  for (const [file, target, label] of [
    ['latest.json', 'linux-x86_64-appimage', 'Download for Linux x86_64 (AppImage)'],
    ['windows.json', 'windows-x86_64', 'Download for Windows 11 (installer)'],
  ]) {
    const latest = await previousRelease(file);
    if (!latest) continue;
    const url = latest.platforms[target].url;
    if (!url.startsWith(`https://github.com/${repo}/releases/download/nightly/Skydocked-`)) throw new Error('Unexpected download address');
    notesLines.push(`- [${label}](${url}) · ${latest.version}`);
  }
  gh('edit', tag, '--notes', notesLines.join('\n'));
  await prune();
}

// Retain 64 builds per platform without exhausting the release asset limit.
// Only remove versioned Nightly files, and only after checking the live manifest.
async function prune() {
  const latest = await previousRelease();
  if (latest?.version !== process.env.VERSION) throw new Error('Published manifest did not match the new build');
  const release = await api('releases/tags/nightly');
  const pattern = windows ? /^Skydocked-\d+\.\d+\.\d+-nightly\.\d+\.\d+-x64-setup\.exe$/
    : /^Skydocked-\d+\.\d+\.\d+-(rolling\.)?nightly\.\d+\.\d+-x86_64\.AppImage$/;
  const packages = release.assets.filter(({ name }) => pattern.test(name))
    .sort((a, b) => b.id - a.id);
  for (const { name } of packages.slice(64)) {
    if (name.includes(latest.version)) continue;
    for (const asset of release.assets.filter((file) => file.name === name || file.name === name + '.sig')) {
      const result = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${asset.id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${GH_TOKEN}` },
      });
      if (!result.ok) throw new Error('Could not retire an old Nightly');
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Publication runs only on main');
  await ({ plan, guide, publish })[process.argv[2]]();
}
