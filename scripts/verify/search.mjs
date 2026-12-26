// Build both revisions with Node 24. Pass the baseline dist directory, then the candidate.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const builds = process.argv.slice(2);
assert.equal(builds.length, 2, 'node scripts/verify/search.mjs <baseline-dist> <candidate-dist>');
const load = (dir, name) => import(pathToFileURL(resolve(dir, name + '.js')));
const { openDatabase } = await load(builds[0], 'db');
const daemons = await Promise.all(builds.map((dir) => load(dir, 'daemon')));

function seed(home, chats, turns, interleaved) {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
  const db = openDatabase(join(home, 'agentd.sqlite'));
  try {
    const insert = db.prepare('INSERT INTO events(session_id,kind,body,created_at) VALUES (?,?,?,?)');
    db.transaction(() => {
      for (let k = 0; k < chats * turns; k++) {
        const i = interleaved ? k % chats : Math.floor(k / turns);
        const j = interleaved ? Math.floor(k / chats) : k % turns;
        const add = (body) => insert.run('s' + i, body.kind, JSON.stringify(body), '2026-12-20T12:00:00.000Z');
        if (j === 0) {
          add({ kind: 'session_created', title: 'Project ' + i, origin: { kind: 'chat' } });
          add({ kind: 'segment_started', system: 'You are helpful.', summary: null, tools: [] });
        }
        const turnId = 't' + j;
        add({ kind: 'turn_started', turnId, text: 'Review the project changes for task ' + j + (i + j === 0 ? ' needle' : ''), context: 'workspace' });
        const text = 'The patch adds support for exports. ' + 'Check the output for stale rows and update the file. '.repeat(8);
        add({ kind: 'assistant_message', turnId, content: [{ type: 'text', text }], stopReason: 'end_turn', model: 'fake', usage: { contextTokens: j * 100, outputTokens: 90 } });
        add({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
      }
    })();
  } finally {
    db.close();
  }
}

function summary(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const mid = sorted.length / 2;
  const median = (sorted[mid - 1] + sorted[mid]) / 2;
  return { median, range: [sorted[0], sorted.at(-1)] };
}

async function measure(homes, query, count) {
  const params = new URLSearchParams({ query });
  if (count) params.set('limit', '20');
  for (let i = 0; i < count; i++) params.append('session', 's' + i);
  const cold = [[], []], warm = [[], []];
  let expected;
  for (let round = 0; round < 6; round++) {
    const running = [];
    try {
      for (const i of [round % 2, 1 - round % 2]) running[i] = await daemons[i].startDaemon(homes[i]);
      for (let sample = 0; sample < 4; sample++) {
        const first = (round + sample) % 2;
        for (const i of [first, 1 - first]) {
          const { url, token } = running[i];
          const start = performance.now();
          const response = await fetch(url + '/v1/search?' + params, { headers: { Authorization: 'Bearer ' + token } });
          const result = await response.json();
          (sample ? warm : cold)[i].push(performance.now() - start);
          assert.equal(response.status, 200);
          expected ??= result;
          assert.deepEqual(result, expected);
        }
      }
    } finally {
      for (const daemon of running) await daemon?.stop();
    }
  }
  for (const [phase, samples] of Object.entries({ cold, warm })) {
    const [before, after] = samples.map(summary);
    console.log(query, count || 'global', expected.total, phase, samples[0].length,
      ...[before.median, ...before.range, after.median, ...after.range, before.median - after.median, before.median / after.median].map((n) => n.toFixed(3)));
  }
}

console.log('query sessions total phase n baseline min max candidate min max saved_ms speedup');
for (const [chats, turns, interleaved] of [[20, 10, false], [50, 200, false], [50, 200, true]]) {
  console.log(chats, 'chats x', turns, 'turns', interleaved ? 'interleaved' : 'grouped');
  const homes = builds.map(() => mkdtempSync(join(tmpdir(), 'search-bench-')));
  try {
    for (const home of homes) seed(home, chats, turns, interleaved);
    for (const [query, count] of interleaved ? [['the', 1]] : [['the', 0], ['patch', 0], ['the', 1], ['the', chats], ['needle', chats], ['absent', chats]]) {
      await measure(homes, query, count);
    }
  } finally {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  }
}
