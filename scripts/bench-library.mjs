// Node 24. Pass files, files per folder, concurrent listings, rounds and the dist directories to compare.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [count, width, concurrency, rounds] = process.argv.slice(2, 6).map(Number);
const builds = process.argv.slice(6);
assert(builds.length >= 2 && [count, width, concurrency, rounds].every((n) => Number.isSafeInteger(n) && n > 0),
  'node scripts/bench-library.mjs 4900 4900 4 12 <serial-dist> <candidate-dist> ...');
assert(count + Math.ceil(count / width) <= 5000, 'fixture exceeds the entry limit');

function summary(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = (p) => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
  return { n: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: percentile(1) };
}

const root = mkdtempSync(join(tmpdir(), 'bench-library-'));
const workspace = join(root, 'workspace');
const unrelated = join(root, 'unrelated.bin');
const runs = [];
let expected;

async function burst({ daemon, http, reads, worst }, record) {
  const samples = [];
  let running = true;
  // One outstanding read at a time, including the last read started before the responses completed.
  const probe = async () => {
    while (running) {
      const start = performance.now();
      const bytes = await readFile(unrelated);
      samples.push(performance.now() - start);
      assert.equal(bytes.length, 16384);
    }
  };
  const listing = async () => {
    const start = performance.now();
    const response = await fetch(daemon.url + '/v1/library', { headers: { Authorization: 'Bearer ' + daemon.token } });
    assert.equal(response.status, 200);
    const body = await response.text();
    if (record) http.push(performance.now() - start);
    return body;
  };
  const requests = Promise.all(Array.from({ length: concurrency }, listing)).finally(() => { running = false; });
  const [bodies] = await Promise.all([requests, probe()]);
  for (const body of bodies) {
    if (expected === undefined) {
      const data = JSON.parse(body);
      assert.equal(data.files.length, count);
      assert.equal(data.truncated, false);
      expected = body;
    }
    assert(body === expected, 'library response changed');
  }
  if (record) {
    for (const ms of samples) reads.push(ms);
    worst.push(samples.reduce((max, ms) => Math.max(max, ms), 0));
  }
}

try {
  writeFileSync(unrelated, Buffer.alloc(16384));
  mkdirSync(workspace);
  for (let i = 0; i < count; i++) {
    const folder = join(workspace, 'folder-' + Math.floor(i / width));
    if (i % width === 0) mkdirSync(folder);
    writeFileSync(join(folder, 'file-' + i + '.md'), 'document');
  }
  for (const build of builds) {
    const { startDaemon } = await import(pathToFileURL(resolve(build, 'daemon.js')));
    const home = join(root, 'home-' + runs.length);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ workspace, provider: { kind: 'fake' }, port: 0 }));
    runs.push({ build, daemon: await startDaemon(home), http: [], reads: [], worst: [] });
  }
  for (let round = -2; round < rounds; round++) {
    for (const run of runs) await burst(run, round >= 0);
    runs.push(runs.shift());
  }
  for (const { build, http, reads, worst } of runs) {
    console.log(JSON.stringify({ build, count, width, concurrency, rounds, httpMs: summary(http), readMs: summary(reads), worstReadPerBurstMs: summary(worst) }));
  }
} finally {
  await Promise.all(runs.map(({ daemon }) => daemon.stop()));
  rmSync(root, { recursive: true, force: true });
}
