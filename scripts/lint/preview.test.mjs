import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeGuide, packagesFor, newerStable, previewVersion, selectRevision } from '../preview.mjs';

const run = (head_sha, conclusion = 'success') => ({ head_sha, conclusion });
const history = ['a', 'b', 'c', 'd'];

test('only a newer tested main revision qualifies, even when newer work failed or was cancelled', () => {
  const ci = [run('unrelated'), run('a', 'failure'), run('b'), run('c'), run('d')];
  assert.equal(selectRevision(history, 'd', ci, [run('b', null)]), 'c');
  assert.equal(selectRevision(history, 'd', ci, [run('b', 'cancelled'), run('b')]), 'c');
  assert.equal(selectRevision(history, 'd', ci, []), 'b');
  assert.equal(selectRevision(history, 'b', ci, []), null);
  assert.equal(selectRevision(history, null, [], []), null);
});

test('a Preview sorts above the current stable version and has a unique retry number', () => {
  assert.equal(previewVersion('version = "0.2.0"', '301', '2'), '0.2.1-rolling.nightly.301.2');
  assert.throws(() => previewVersion('version = "0.2.0"', '', '2'));
});

test('an exact merged change provides plain steps, an expected result and a draft prompt', () => {
  const change = { sha: 'abc', title: 'Fallback' };
  const pr = { merged_at: 'today', merge_commit_sha: 'abc', base: { ref: 'main' }, body: [
    '## What changes', 'Copy code accurately', '## Try it', '<!-- - ignored -->', '1. Copy the reply.', '- Paste it.',
    '## Expected result', 'Spacing survives.', '## Test prompt', 'Show SELECT 2 * 3;', '## Other', 'Ignored',
  ].join('\r\n') };
  assert.deepEqual(changeGuide(change, pr), {
    sha: 'abc', title: 'Copy code accurately', internal: false, steps: ['Copy the reply.', 'Paste it.'],
    expected: 'Spacing survives.', prompt: 'Show SELECT 2 * 3;',
  });
  assert.equal(changeGuide(change, { ...pr, body: '## What changes\nInternal only' }).internal, true);
  for (const missing of [undefined, { ...pr, merged_at: null }, { ...pr, merge_commit_sha: 'def' }]) {
    const entry = changeGuide(change, missing);
    assert.equal(entry.title, 'Fallback');
    assert.equal(entry.prompt, '');
    assert.deepEqual(entry.steps, []);
  }
});

test('the first Linux Nightly sorts above installed Preview versions, then uses the normal nightly suffix', () => {
  assert.equal(previewVersion('version = "0.2.1"', '310', '1'), '0.2.2-nightly.310.1');
});

test('Stable requires an increasing full release and includes both update targets', () => {
  assert.equal(newerStable('0.2.10', '0.2.9'), true);
  for (const value of ['0.2.9', '0.2.8', '0.2.10-nightly.1']) assert.equal(newerStable(value, '0.2.9'), false);
  const linux = { 'linux-x86_64-appimage': 'Skydocked-0.3.0-x86_64.AppImage' };
  const windows = { 'windows-x86_64': 'Skydocked-0.3.0-x64-setup.exe' };
  assert.deepEqual(packagesFor('0.3.0', 'stable', 'linux'), { ...linux, ...windows });
  assert.deepEqual(packagesFor('0.3.0', 'nightly', 'linux'), linux);
  assert.deepEqual(packagesFor('0.3.0', 'nightly', 'windows'), windows);
});
