// Plans a nightly build and writes its page. .github/workflows/nightly.yml runs it with `gh` signed in.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const KEPT = 7;
const MAX_STEPS = 5;
const INSTALLER = /^Skydocked-Nightly-(\d{8})\.\d+\.exe$/;
const TITLE = 'Skydocked Nightly';
const LABEL = 'nightly';
const BOT = 'github-actions[bot]';
const EVERYDAY = [
  'Open Skydocked Nightly. Your Bots and chats should still be there.',
  'Send a Bot a message. It should answer.',
  'Close Skydocked Nightly and open it again. The answer should still be there.',
];

/** GitHub renders this text. It may not mention people or add markup. */
export const plain = (text) => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|~]/g, '\\$&').replaceAll('@', '@\u200b');

/** Reads `git log --first-parent --format=%H%x09%s%x09%b%x00`: one entry for each merge or direct commit on main. */
export function readChanges(log) {
  return log.split('\0').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [sha, subject, body = ''] = entry.split('\t');
    const merge = /^Merge pull request #(\d+)/.exec(subject);
    const squash = /^(.*) \(#(\d+)\)$/.exec(subject);
    if (merge) return { sha, number: Number(merge[1]), title: body.trim().split('\n')[0] || subject };
    if (squash) return { sha, number: Number(squash[2]), title: squash[1] };
    return { sha, number: null, title: subject };
  });
}

/** The list under "Try it" in a pull request. */
export function stepsIn(body) {
  const section = /^#{1,6}[ \t]*try it[ \t]*$([\s\S]*?)(?=^#{1,6}[ \t]|(?![\s\S]))/im.exec((body ?? '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, ''));
  return [...(section?.[1] ?? '').matchAll(/^[ \t]*(?:[-*]|\d+[.)])[ \t]+(\S.*)$/gm)].map(([, step]) => step);
}

export function stepsFor(changes) {
  const told = changes.flatMap(({ number, steps }) => steps.map((step) => `${plain(step)} (#${number})`));
  return [...told, ...EVERYDAY].slice(0, MAX_STEPS);
}

const JOBS = [
  [/side by side/i, 'Skydocked and Skydocked Nightly did not run together safely'],
  [/windows-app \(rust\)/, 'A test of the desktop app failed'],
  [/windows-app \((installer|nightly)\)/, 'The app did not build, install or start'],
  [/windows \(\d+\)/, 'A test of the Bot engine failed'],
  [/plan/i, 'main was not ready to build'],
  [/offer/i, 'The installer could not be stored'],
  [/linux/i, 'The Linux AppImage failed to build or start'],
  [/publish/i, 'Signing or publishing the packages failed'],
  [/website/i, 'The website upload failed'],
];
export const explain = (job) => JOBS.find(([name]) => name.test(job))?.[1] ?? `The step "${plain(job)}" failed`;

const day = (stamp) => `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
const listed = (changes) => changes.map(({ number, title }) => `- ${plain(title)}${number ? ` (#${number})` : ''}`).join('\n') || '- Nothing new.';
const linked = ({ name, url }) => `[${day(INSTALLER.exec(name)[1])}](${url})`;

export function page({ outcome, good, changes, compared, failures, runUrl, website, version }) {
  const [newest, ...older] = good;
  const since = compared ? 'Since the last good nightly:' : 'These are the latest changes in this build.';
  const parts = [];
  if (outcome === 'failed') {
    parts.push(`## The last build failed\n\nThere is no new installer. ${newest ? `Stay on the one from ${linked(newest)}.` : 'There is no good nightly yet.'}`);
    parts.push(`**What broke**\n\n${failures.map(({ name, url, details }) => `- [${explain(name)}](${url})${details.map((detail) => `\n  - ${plain(detail).slice(0, 300)}`).join('')}`).join('\n')}`);
    parts.push(`**What could have caused it**\n\n${listed(changes)}`);
    parts.push(`[See the whole run](${runUrl})`);
  } else if (newest) {
    parts.push(`## [Download the nightly of ${day(INSTALLER.exec(newest.name)[1])}](${newest.url})\n\nVersion \`${version || INSTALLER.exec(newest.name)[0].slice(18, -4)}\`. Sign in to GitHub first. It installs beside Skydocked, with its own chats.`);
    if (website) {
      parts.push(website === 'success'
        ? 'GitHub has the installer. The [website](https://www.skydocked.com/download) upload succeeded.'
        : `GitHub has the installer. The [website upload](${runUrl}) did not finish. Use the GitHub download above. Retry the failed website job from this run.`);
    }
    parts.push(`**What changed**\n\n${since}\n\n${listed(changes)}`);
    parts.push(`**What to try**\n\n${stepsFor(changes).map((step, i) => `${i + 1}. ${step}`).join('\n')}`);
  }
  if (older.length) parts.push(`**Older good nightlies**\n\n${older.map((build) => `- ${linked(build)}`).join('\n')}`);
  parts.push('[How to use nightlies](https://github.com/l0cky12/Skydocked/blob/main/docs/nightly.md)');
  return `${parts.join('\n\n')}\n`;
}

const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_REF: ref, GITHUB_EVENT_NAME: event, GITHUB_SERVER_URL: server } = process.env;
const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME;
const sha = process.env.HEAD_SHA;
const isMain = ref === 'refs/heads/main';
const api = (path, ...more) => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`, ...more], { encoding: 'utf8', maxBuffer: 1 << 28 }));
const output = (values) => appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));

// A website receipt can be in a later run than its checked installer.
function goodNightlies() {
  const { workflow_runs: runs } = api(`actions/workflows/${isMain ? 'release' : 'nightly'}.yml/runs?branch=${encodeURIComponent(branch)}&per_page=100`);
  const good = [];
  const uploaded = new Set();
  for (const run of runs) {
    if (good.length === KEPT) break;
    if (isMain && run.event === 'pull_request') continue;
    const assets = api(`actions/runs/${run.id}/artifacts?per_page=100`).artifacts.filter(asset => !asset.expired);
    for (const { name } of assets) if (name.startsWith('website-')) uploaded.add(name.slice('website-'.length));
    const installer = assets.find(({ name }) => INSTALLER.test(name));
    if (installer) {
      const { name, id } = installer;
      const version = name.slice('Skydocked-Nightly-'.length, -4);
      good.push({ name, version, published: uploaded.has(version), run: run.id, sha: run.head_sha, url: `${server}/${repo}/actions/runs/${run.id}/artifacts/${id}` });
    }
  }
  return good;
}

export function changesSince(last, head) {
  // A force push can remove the last good build from the branch.
  const kept = last && spawnSync('git', ['merge-base', '--is-ancestor', last, head]).status === 0;
  const range = kept ? [`${last}..${head}`] : ['-10', head];
  const log = execFileSync('git', ['log', '--first-parent', '--format=%H%x09%s%x09%b%x00', ...range], { encoding: 'utf8' });
  return { changes: readChanges(log), compared: Boolean(kept) };
}

function assertHealthy() {
  for (const workflow of ['ci.yml', 'desktop.yml']) {
    const [last] = api(`actions/workflows/${workflow}/runs?branch=main&event=push&status=completed&per_page=10`).workflow_runs.filter(({ conclusion }) => conclusion !== 'cancelled');
    if (last && last.conclusion !== 'success') throw new Error(`The ${last.name} check of main failed: ${last.html_url}`);
  }
}

function plan() {
  const [last, previous] = goodNightlies();
  if (event !== 'workflow_dispatch' && last?.sha === sha) {
    if (isMain && event === 'schedule' && !last.published) {
      output({ build: false, retry: last.run, version: last.version, since: previous?.sha ?? '' });
      return appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Retrying the website upload of the [checked installer](${last.url}).\n`);
    }
    output({ build: false });
    return appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Nothing was merged since the last good nightly, so there is nothing to build. [Download it again](${last.url})\n`);
  }
  output({ since: last?.sha ?? '' });
  if (isMain) assertHealthy();
  const stamp = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()).replaceAll('-', '');
  output({ build: true, version: `${stamp}.${process.env.GITHUB_RUN_NUMBER}` });
}

function failuresOf() {
  const { jobs } = api(`actions/runs/${runId}/jobs?per_page=100`);
  return jobs.filter(({ conclusion }) => ['failure', 'timed_out'].includes(conclusion)).map(({ id, name, html_url: url }) => {
    const notes = api(`check-runs/${id}/annotations`).filter(({ annotation_level: level, message }) => level === 'failure' && !message.startsWith('Process completed'));
    return { name, url, details: notes.slice(0, 3).map(({ message }) => message) };
  });
}

function savePage(body, news) {
  const [issue] = api(`issues?creator=${encodeURIComponent(BOT)}&labels=${LABEL}&state=open`);
  if (!issue) execFileSync('gh', ['label', 'create', LABEL, '--repo', repo, '--force', '--description', 'The page of the newest nightly build']);
  const { number } = issue
    ? api(`issues/${issue.number}`, '--method', 'PATCH', '-f', `body=${body}`)
    : api('issues', '-f', `title=${TITLE}`, '-f', `body=${body}`, '-f', `labels[]=${LABEL}`);
  api(`issues/${number}/comments`, '-f', `body=${news}`);
}

function report() {
  const outcome = process.env.OUTCOME;
  const good = goodNightlies();
  const { changes, compared } = changesSince(process.env.SINCE, sha);
  const withSteps = changes.map((change) => ({ ...change, steps: change.number ? stepsIn(api(`pulls/${change.number}`).body) : [] }));
  const failures = outcome === 'failed' ? failuresOf() : [];
  const runUrl = `${server}/${repo}/actions/runs/${runId}`;
  const body = page({ outcome, good, version: process.env.RELEASE_VERSION, changes: withSteps, compared, failures, runUrl, website: isMain ? process.env.WEBSITE : undefined });
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
  // A pull request only shows what the page would say.
  if (isMain) savePage(body, body);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const commands = { plan, report };
  commands[process.argv[2]]();
}
