// Run after npm run build. Each pair is a daemon main.js and its headless Rust client.
// The foreground probe runs outside both processes so a blocked daemon cannot delay its timer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { openDatabase } from '../dist/db.js';
import { Agent } from './verify/harness.mjs';

const [, , count, depth, samples, ...pairs] = process.argv;
assert.ok(pairs.length >= 2 && pairs.length % 2 === 0);
const folder = mkdtempSync(join(tmpdir(), 'bench-routines-'));
const clients = [];

function seed(home) {
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const date = '2026-12-20T12:00:00.000Z';
  const routine = db.prepare('INSERT INTO routines VALUES (?, ?, ?, ?, 1, NULL, ?, ?)');
  const run = db.prepare("INSERT INTO routine_runs (id, routine_id, trigger, scheduled_for, started_at, session_id) VALUES (?, ?, 'manual', NULL, ?, ?)");
  const event = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    for (let i = 0; i < Number(count); i++) {
      const routineId = 'r' + i;
      routine.run(routineId, routineId, 'test', JSON.stringify({ kind: 'interval', everySeconds: 600 }), date, date);
      for (let j = 0; j < Number(depth); j++) {
        const turnId = routineId + '_' + j;
        run.run(turnId, routineId, date, turnId);
        for (const body of [
          { kind: 'session_created', title: turnId, origin: { kind: 'cron', jobId: routineId, scheduledFor: date } },
          { kind: 'turn_started', turnId, text: 'test', context: '' },
          { kind: 'assistant_message', turnId, content: [{ type: 'text', text: 'ok' }], usage: { contextTokens: 1, outputTokens: 1 }, stopReason: 'end_turn', model: 'fake' },
          { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
        ]) event.run(turnId, body.kind, JSON.stringify(body), date);
      }
    }
  })();
  db.close();
}

async function measure({ agent, child, lines, polls, foreground }, warmup) {
  let done = false;
  const delays = [];
  const probe = async () => {
    while (!done) {
      const start = performance.now();
      await agent.client.call('GET', '/v1/health');
      delays.push(performance.now() - start);
      await sleep(2);
    }
  };
  child.stdin.write('poll\n');
  const probing = probe();
  const { value } = await lines.next();
  done = true;
  await probing;
  assert.ok(value, 'routine client exited without a timing');
  const split = value.indexOf(' ');
  const elapsed = Number(value.slice(0, split));
  assert.ok(split > 0 && Number.isFinite(elapsed) && elapsed >= 0, 'invalid routine timing');
  const listing = JSON.parse(value.slice(split + 1));
  assert.equal(listing.routines.length, Number(count));
  assert.equal(listing.runs.length, Number(count) * Math.min(100, Number(depth)));
  if (!warmup) {
    polls.push(elapsed);
    foreground.push(...delays);
  }
  return listing;
}

function summary(values) {
  values.sort((a, b) => a - b);
  const percentile = (p) => +values[Math.ceil(p * values.length) - 1].toFixed(2);
  const middle = values.length / 2;
  const median = (values[Math.ceil(middle) - 1] + values[Math.floor(middle)]) / 2;
  return { n: values.length, min: +values[0].toFixed(2), median: +median.toFixed(2), p95: percentile(0.95), max: percentile(1) };
}

try {
  for (let i = 0; i < pairs.length; i += 2) {
    const agent = new Agent({ entry: resolve(pairs[i]), folder });
    seed(agent.home);
    await agent.boot();
    const child = spawn(resolve(pairs[i + 1]), [agent.home], { stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    clients.push({ name: pairs[i + 1], agent, child, lines, polls: [], foreground: [] });
  }
  for (let round = 0; round <= Number(samples); round++) {
    let expected;
    for (const client of clients) {
      const listing = await measure(client, round === 0);
      expected ??= listing;
      assert.deepEqual(listing, expected);
    }
    clients.push(clients.shift());
  }
  for (const { name, polls, foreground } of clients) {
    console.log(JSON.stringify({ name, pollMs: summary(polls), healthMs: summary(foreground) }));
  }
} finally {
  for (const { child, agent } of clients) {
    child.stdin.end();
    await agent.shutDown();
  }
  rmSync(folder, { recursive: true });
}
