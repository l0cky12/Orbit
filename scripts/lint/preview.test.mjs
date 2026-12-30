import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeGuide, packagesFor, newerStable, nextVersion, promotion, selectRevision } from '../preview.mjs';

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

test('one version advances past legacy Preview, then follows the published Stable release', () => {
  const next = (published, previous) => nextVersion('version = "0.2.0"', published, previous, '20261231', '102');
  assert.equal(next(null, '0.2.1-rolling.nightly.98.1'), '0.2.2-nightly.20261231.102');
  assert.equal(next('v0.2.2', '0.2.2-nightly.20261231.100'), '0.2.3-nightly.20261231.102');
  assert.throws(() => next(null, '0.2.2-nightly.20261231.103'));
  assert.throws(() => next(null, '0.2.2-nightly.20270101.1'));
  assert.throws(() => next('bad'));
});

test('Stable promotes only a full two-platform Nightly', () => {
  assert.equal(newerStable('0.2.10', '0.2.9'), true);
  for (const value of ['0.2.9', '0.2.8', '0.2.10-nightly.1']) assert.equal(newerStable(value, '0.2.9'), false);
  const current = { version: '0.3.0-nightly.20261231.101', platforms: { 'windows-x86_64': { signature: 'sig' } } };
  assert.throws(() => promotion(current));
  current.platforms['linux-x86_64-appimage'] = { signature: 'sig' };
  assert.equal(promotion(current), '0.3.0');
  assert.deepEqual(packagesFor('0.3.0'), {
    'linux-x86_64-appimage': 'Skydocked-0.3.0-x86_64.AppImage',
    'windows-x86_64': 'Skydocked-0.3.0-x64-setup.exe',
  });
});
