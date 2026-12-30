import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { changesSince, explain, page, plain, readChanges, stepsFor, stepsIn } from '../nightly.mjs';

const build = (stamp, id) => ({ name: `Skydocked-Nightly-${stamp}.${id}.exe`, sha: 'a', url: `https://example.test/${id}` });
const change = { sha: 'a', number: 7, title: 'Add reminders', steps: ['Open a chat. You see a clock.'] };

test('names each merge, squash and direct commit once', () => {
  const log = 'a1\tMerge pull request #311 from me/x\tInstall new bots\n\nMore\0\nb2\tAdd reminders (#312)\t\0\nc3\tFix a typo\t\0\n';
  assert.deepEqual(readChanges(log), [
    { sha: 'a1', number: 311, title: 'Install new bots' },
    { sha: 'b2', number: 312, title: 'Add reminders' },
    { sha: 'c3', number: null, title: 'Fix a typo' },
  ]);
});

test('a missing nightly commit falls back to recent changes without claiming a comparison', () => {
  const recent = changesSince(undefined, 'HEAD');
  assert.equal(recent.compared, false);
  assert.ok(recent.changes.length > 0 && recent.changes.length <= 10);
  assert.deepEqual(changesSince('0'.repeat(40), 'HEAD'), recent);
  assert.deepEqual(changesSince('HEAD', 'HEAD'), { compared: true, changes: [] });

  for (const changes of [[], [change], [change, { ...change, number: 8, steps: [] }]]) {
    const good = [build('20261231', 9)];
    const text = page({ outcome: 'good', good, changes, compared: false });
    assert.match(text, /latest changes in this build/);
    assert.doesNotMatch(text, /Since the last good nightly|first nightly/);
    assert.match(page({ outcome: 'good', good, changes, compared: true }), /Since the last good nightly/);
  }
});

test('reads the steps under Try it and nothing else', () => {
  assert.deepEqual(stepsIn('## Why\n- because\n\n## Try it\r\n<!-- - an example -->\n1. Open **Settings**.\n- Press Save.\n\n## Tests\n- passed'), ['Open **Settings**.', 'Press Save.']);
  assert.deepEqual(stepsIn('### try it\n* Last section'), ['Last section']);
  for (const body of [null, '', 'Try it\n- no heading', '## Try it\n\n## Next\n- other']) assert.deepEqual(stepsIn(body), []);
});

test('gives five steps at most, those of the changes first', () => {
  assert.match(stepsFor([change])[0], /You see a clock\. \(#7\)$/);
  assert.equal(stepsFor([change, change, change, change, change, change]).length, 5);
  assert.equal(stepsFor([]).length, 3);
});

test('text from pull requests cannot mention people or add markup', () => {
  assert.equal(plain('Hi @someone <img src=x> [a](b)\n# c'), 'Hi @\u200bsomeone \\<img src=x\\> \\[a\\](b) # c');
});

test('a good night leads with its download and keeps the older ones', () => {
  const text = page({ outcome: 'good', good: [build('20261231', 9), build('20261230', 8)], changes: [change], compared: true, failures: [], runUrl: 'https://example.test/run' });
  assert.match(text, /^## \[Download the nightly of 2026-12-31\]\(https:\/\/example\.test\/9\)/);
  assert.match(text, /Version `20261231\.9`/);
  assert.match(text, /Since the last good nightly/);
  assert.match(text, /- Add reminders \(#7\)/);
  assert.match(text, /Older good nightlies\*\*\n\n- \[2026-12-30\]/);
});

test('a failed night says what broke, names the suspects and offers only the last good installer', () => {
  const failures = [{ name: 'windows / windows (4)', url: 'https://example.test/job', details: ['expected 1 to be 2'] }];
  const text = page({ outcome: 'failed', good: [build('20261230', 8)], changes: [change], compared: true, failures, runUrl: 'https://example.test/run' });
  assert.doesNotMatch(text, /Download the nightly/);
  assert.match(text, /Stay on the one from \[2026-12-30\]/);
  assert.match(text, /\[A test of the Bot engine failed\]\(https:\/\/example\.test\/job\)\n {2}- expected 1 to be 2/);
  assert.match(text, /could have caused it\*\*\n\n- Add reminders \(#7\)/);
  const first = page({ outcome: 'failed', good: [], changes: [], compared: false, failures, runUrl: 'x' });
  assert.match(first, /There is no good nightly yet/);
});

test('every job of the workflow has a plain explanation', () => {
  for (const job of ['Plan', 'windows / windows (1)', 'windows / windows-app (rust)', 'windows / windows-app (installer)', 'windows / windows-app (nightly)', 'windows / Side by side', 'Offer', 'Publish']) {
    assert.doesNotMatch(explain(job), /^The step/, job);
  }
});

test('a failed website upload retries the same retained installer only until publication succeeds', t => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    PATH: dir, GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main', GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REPOSITORY: 'example/test', HEAD_SHA: 'same', GH_TOKEN: 'fixture',
  };
  const version = '20261231.42';
  const installer = `Skydocked-Nightly-${version}.exe`;
  writeFileSync(join(dir, 'gh'), `#!${process.execPath}
    import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
    import { basename } from 'node:path';
    const [, , cmd, arg, , file] = process.argv;
    const json = value => console.log(JSON.stringify(value));
    if (cmd === 'api') {
      if (arg.includes('release.yml/runs')) json({workflow_runs: [44, 43, 42].map(id => ({ id, head_sha: 'same' }))});
      else if (arg.includes('/42/artifacts')) json({artifacts: [{ name: '${installer}', id: 123 }]});
      else if (arg.includes('/43/artifacts') && process.env.RECEIPT) json({artifacts: [{ name: 'website-${version}' }]});
      else if (arg.includes('/artifacts')) json({artifacts: []});
      else process.exit(3);
    } else if (cmd === 'release') {
      if (arg === 'list') json([{tagName: 'nightly'}]);
      else if (arg === 'view') json({assets: existsSync('nightly.json') ? [{name: 'nightly.json'}, ...JSON.parse(readFileSync('nightly.json')).releases[0].files] : []});
      else if (arg === 'download') console.log(readFileSync('nightly.json', 'utf8'));
      else if (arg === 'upload') {
        if (process.env.FAIL_UPLOAD) process.exit(4);
        appendFileSync('uploads', basename(file) + '\\n');
        copyFileSync(file, basename(file));
      } else process.exit(5);
    } else process.exit(6);`, { mode: 0o700 });
  const invoke = (script, arg, extra) => execFileSync(process.execPath, [fileURLToPath(new URL('../' + script, import.meta.url)), arg],
    { cwd: dir, env: { ...env, ...extra, TMPDIR: dir }, stdio: 'pipe' });
  const plan = extra => {
    writeFileSync(env.GITHUB_OUTPUT, '');
    invoke('nightly.mjs', 'plan', extra);
    return Object.fromEntries(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('\n').map(line => line.split('=')));
  };
  mkdirSync(join(dir, 'built'));
  writeFileSync(join(dir, 'built', `Skydocked Nightly_0.2.0-nightly.${version}_x64-setup.exe`), 'MZ');
  const publish = extra => invoke('publish-nightly.mjs', 'built', extra);
  assert.throws(() => publish({ GH_TOKEN: '' }), /Not on the website/);
  assert.throws(() => publish({ FAIL_UPLOAD: '1' }));
  assert.deepEqual(plan(), { build: 'false', retry: '42', version, since: '' });
  publish();
  publish(); // A retry after a lost receipt must not replace the same release.
  assert.deepEqual(readFileSync(join(dir, 'uploads'), 'utf8').trim().split('\n'), [`Skydocked-Nightly_0.2.0-nightly.${version}_x64-setup.exe`, 'nightly.json']);
  assert.deepEqual(plan({ RECEIPT: '1' }), { build: 'false' });
  const report = website => page({ outcome: 'good', good: [build('20261231', 42)], changes: [], website, runUrl: 'example.test/run' });
  assert.match(report('failure'), /GitHub has the installer.*website upload.*did not finish/);
  assert.match(report('success'), /GitHub has the installer.*website.*upload succeeded/);
});
