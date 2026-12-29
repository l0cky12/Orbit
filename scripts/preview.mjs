// The release workflow runs this on main. Never take a build ref or a signing target from a pull request.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readChanges, stepsIn } from './nightly.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const repo = 'l0cky12/Skydocked';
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
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}-preview.${run}.${attempt}`;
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

async function previousRelease() {
  const release = await api('releases/tags/preview', true);
  if (!release) return null;
  if (!release.prerelease) throw new Error('Refusing to change a stable release');
  const latest = release.assets.find((asset) => asset.name === 'latest.json');
  if (!latest) return null;
  const response = await fetch(latest.url, { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/octet-stream' } });
  if (!response.ok) throw new Error('Cannot read the current Preview manifest');
  const previous = await response.json();
  if (!/^[0-9a-f]{40}$/.test(previous.revision)) throw new Error('Missing Preview revision');
  return previous;
}

async function plan() {
  const runs = async (workflow) => (await api(`actions/workflows/${workflow}.yml/runs?event=push&branch=main&per_page=100`)).workflow_runs;
  const [ci, desktop, previous] = await Promise.all([runs('ci'), runs('desktop'), previousRelease()]);
  const history = git('rev-list', '--first-parent', 'HEAD').split('\n');
  if (previous && !history.includes(previous.revision)) throw new Error('Preview history diverged from main');
  const sha = selectRevision(history, previous?.revision, ci, desktop);
  if (!sha) return console.log('No new tested revision.');
  if (!git('ls-tree', '--name-only', sha, 'scripts/preview.mjs')) return console.log('Waiting for the first tested Preview commit.');
  const version = previewVersion(git('show', `${sha}:src-tauri/Cargo.toml`), GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT);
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

async function manifest() {
  const { VERSION: version, REVISION: revision, PREVIOUS } = process.env;
  const current = await previousRelease();
  if ((current?.revision ?? '') !== PREVIOUS) throw new Error('Preview changed while building');
  const name = `Skydocked-${version}-x86_64.AppImage`;
  const signature = readFileSync(`updater/${name}.sig`, 'utf8').trim();
  if (!signature) throw new Error('Missing signature');
  const url = `https://github.com/${repo}/releases/download/preview/${name}`;
  writeFileSync('updater/latest.json', JSON.stringify({
    version, revision, run: Number(GITHUB_RUN_NUMBER), pub_date: new Date().toISOString(),
    notes: readFileSync('updater/notes.txt', 'utf8'),
    platforms: { 'linux-x86_64-appimage': { url, signature } },
  }, null, 2));
}

// Retain a week of typical builds without exhausting the release asset limit.
// Only remove versioned Preview files, and only after checking the live manifest.
async function prune() {
  const latest = await previousRelease();
  if (latest?.version !== process.env.VERSION) throw new Error('Published manifest did not match the new build');
  const release = await api('releases/tags/preview');
  const packages = release.assets.filter(({ name }) => /^Skydocked-\d+\.\d+\.\d+-preview\.\d+\.\d+-x86_64\.AppImage$/.test(name))
    .sort((a, b) => b.id - a.id);
  for (const { name } of packages.slice(64)) {
    if (name.includes(latest.version)) continue;
    for (const asset of release.assets.filter((file) => file.name === name || file.name === name + '.sig')) {
      const result = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${asset.id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${GH_TOKEN}` },
      });
      if (!result.ok) throw new Error('Could not retire an old Preview');
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Preview runs only on main');
  await ({ plan, guide, manifest, prune })[process.argv[2]]();
}
