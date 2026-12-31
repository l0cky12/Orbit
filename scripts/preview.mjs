// The release workflow runs this on main. Never take a build ref or a signing target from a pull request.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readChanges, stepsIn } from './nightly.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const repo = 'l0cky12/Skydocked';
const stable = process.env.STABLE === 'true';
const manifestName = 'latest.json';
const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', repo], { stdio: 'inherit' });
const { GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_RUN_NUMBER, GH_TOKEN } = process.env;

// An upload blocks this script for so long that GitHub closes the idle connection. The next request then fails once.
const read = (url, options) => fetch(url, options).catch(() => fetch(url, options));

async function api(path, optional = false) {
  const result = await read(`https://api.github.com/repos/${repo}/${path}`, {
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

// Old Linux builds used 0.2.1-preview and 0.2.1-rolling.nightly. A plain
// 0.2.1-nightly would sort below both, so start the shared series at 0.2.2.
export function nextVersion(cargo, published, previous, date, run) {
  const source = /^version = "(\d+\.\d+\.\d+)"$/m.exec(cargo)?.[1];
  if (!source || !/^\d{8}$/.test(date) || !/^[1-9]\d*$/.test(run)) throw new Error('Invalid release inputs');
  let base = source;
  if (published) {
    if (!/^v\d+\.\d+\.\d+$/.test(published)) throw new Error('Invalid Stable tag');
    if (newerStable(published.slice(1), base)) base = published.slice(1);
  }
  const [major, minor, patch] = base.split('.').map(Number);
  let target = `${major}.${minor}.${patch + 1}`;
  if (newerStable('0.2.2', target)) target = '0.2.2';
  const last = /^(\d+\.\d+\.\d+)-nightly\.(\d{8})\.(\d+)$/.exec(previous ?? '');
  if (last && newerStable(last[1], target)) throw new Error('Version would go backwards');
  if (last && last[1] === target && (date < last[2] || (date === last[2] && Number(run) <= Number(last[3])))) {
    throw new Error('Nightly number would go backwards');
  }
  return `${target}-nightly.${date}.${run}`;
}

export function promotion(current) {
  const version = /^(\d+\.\d+\.\d+)-nightly\.\d{8}\.\d+$/.exec(current?.version)?.[1];
  if (!version || !current.platforms?.['linux-x86_64-appimage']?.signature || !current.platforms?.['windows-x86_64']?.signature) {
    throw new Error('Publish a tested two-platform Nightly before promoting it');
  }
  return version;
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
  const response = await read(latest.url, { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/octet-stream' } });
  if (!response.ok) throw new Error('Cannot read the current Nightly manifest');
  const previous = await response.json();
  if (!/^[0-9a-f]{40}$/.test(previous.revision)) throw new Error('Missing Nightly revision');
  return previous;
}

async function plan() {
  if (stable && process.env.NIGHTLY === 'true') throw new Error('Choose just one release channel');
  const previous = await previousRelease();
  const history = git('rev-list', '--first-parent', 'HEAD').split('\n');
  if (previous && !history.includes(previous.revision)) throw new Error('Nightly history diverged from main');
  const sha = stable ? previous?.revision : history[0];
  let version;
  if (stable) {
    version = promotion(previous);
    await checkStable(version);
  } else {
    if (previous?.revision === sha) return console.log('Already published this revision.');
    const runs = async (workflow) => (await api(`actions/workflows/${workflow}.yml/runs?branch=main&head_sha=${sha}&per_page=100`))
      .workflow_runs.filter(run => ['push', 'workflow_dispatch'].includes(run.event));
    const [ci, desktop] = await Promise.all([runs('ci'), runs('desktop')]);
    if (!desktop.length || !selectRevision([sha], null, ci, desktop)) {
      // A merge can wait for its checks. The daily run fails instead, because updates stop for everyone until main passes.
      const failed = [ci, desktop].map(([latest]) => latest).filter((run) => run?.conclusion && run.conclusion !== 'success');
      if (GITHUB_EVENT_NAME === 'schedule' && failed.length) {
        throw new Error(`Nightly is stuck at ${previous?.version ?? 'nothing'}, because main does not pass: ${failed.map((run) => run.html_url).join(' ')}`);
      }
      return console.log('Waiting for CI and Desktop on this exact revision.');
    }
    const published = await api('releases/latest', true);
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    version = nextVersion(git('show', `${sha}:src-tauri/Cargo.toml`), published?.tag_name, previous?.version, date, GITHUB_RUN_NUMBER);
  }
  const stamp = stable ? '' : version.split('-nightly.')[1];
  appendFileSync(GITHUB_OUTPUT, `stamp=${stamp}\n`);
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
  const priorStable = process.env.PREVIOUS === 'stable' ? await api('releases/latest', true) : null;
  const previous = priorStable && /^v\d+\.\d+\.\d+$/.test(priorStable.tag_name) && git('tag', '--list', priorStable.tag_name)
    ? git('rev-list', '-1', priorStable.tag_name) : process.env.PREVIOUS;
  const end = entries.findIndex(({ sha }) => sha === previous);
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

export function packagesFor(version) {
  return {
    'linux-x86_64-appimage': `Skydocked-${version}-x86_64.AppImage`,
    'windows-x86_64': `Skydocked-${version}-x64-setup.exe`,
  };
}

async function publish() {
  const { VERSION: version, REVISION: revision, PREVIOUS } = process.env;
  const tag = stable ? `v${version}` : 'nightly';
  const files = packagesFor(version);
  const assets = [];
  const platforms = {};
  for (const [target, name] of Object.entries(files)) {
    const signature = readFileSync(`updater/${name}.sig`, 'utf8').trim();
    if (!signature) throw new Error('Missing signature');
    assets.push(`updater/${name}`);
    // The manifest holds the signature that the app checks. Nightly leaves out the separate file to keep its download list short.
    if (stable) assets.push(`updater/${name}.sig`);
    platforms[target] = { url: `https://github.com/${repo}/releases/download/${tag}/${name}`, signature };
  }
  const manifest = `updater/${manifestName}`;
  const notes = readFileSync('updater/notes.txt', 'utf8');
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
  if ((current?.revision ?? '') !== PREVIOUS) throw new Error('Nightly changed while building');
  if (!await api('releases/tags/nightly', true)) {
    gh('create', tag, '--target', revision, '--prerelease', '--latest=false', '--title', 'Skydocked Nightly',
      '--notes', 'Early builds for Linux and Windows. Downloads appear after both packages have been verified.');
  }
  gh('upload', tag, ...assets);
  gh('upload', tag, manifest, '--clobber');
  writeFileSync('updater/windows.json', readFileSync(manifest));
  gh('upload', tag, 'updater/windows.json', '--clobber');
  // Older Preview clients still check this URL. Point them at the signed Nightly image.
  if ((await api('releases/tags/preview', true))?.prerelease) gh('upload', 'preview', manifest, '--clobber');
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
  notesLines.push('', '## What changed', '', notes.replaceAll('@', '@\u200b'));
  gh('edit', tag, '--notes', notesLines.join('\n'));
  await prune();
}

// Keep the newest builds of each platform, so that people can go back from a bad one.
// Only remove versioned Nightly files, and only after checking the live manifest.
const KEPT_BUILDS = 3;
async function prune() {
  const latest = await previousRelease();
  if (latest?.version !== process.env.VERSION) throw new Error('Published manifest did not match the new build');
  const release = await api('releases/tags/nightly');
  const patterns = [/^Skydocked-\d+\.\d+\.\d+-nightly\.\d+\.\d+-x64-setup\.exe$/,
    /^Skydocked-\d+\.\d+\.\d+-(rolling\.)?nightly\.\d+\.\d+-x86_64\.AppImage$/];
  const packages = patterns.flatMap(pattern => release.assets.filter(({ name }) => pattern.test(name))
    .sort((a, b) => b.id - a.id).slice(KEPT_BUILDS)).filter(({ name }) => !name.includes(latest.version));
  // Earlier releases uploaded a signature next to each package.
  const signatures = release.assets.filter(({ name }) => name.endsWith('.sig') && patterns.some(pattern => pattern.test(name.slice(0, -4))));
  for (const { id } of [...packages, ...signatures]) {
    const result = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${GH_TOKEN}` },
    });
    if (!result.ok) throw new Error('Could not retire an old Nightly');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Publication runs only on main');
  await ({ plan, guide, publish })[process.argv[2]]();
}
