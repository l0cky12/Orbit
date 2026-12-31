// Node 24. Compare two built trees, one history size per invocation.
// flock /tmp/skydocked-hunt.lock node scripts/bench-session-view.mjs 2000 11 artifacts/before dist
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [turns, rounds] = process.argv.slice(2, 4).map(Number);
const builds = process.argv.slice(4);
assert(builds.length === 2 && [turns, rounds].every((n) => Number.isSafeInteger(n) && n > 0));
const root = mkdtempSync(join(tmpdir(), 'bench-view-'));
const runs = [];
const date = '2026-12-20T12:00:00.000Z';

function seed(db) {
  const insert = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const add = (seat, body) => insert.run(seat, body.kind, JSON.stringify(body), date);
  db.transaction(() => {
    db.prepare('INSERT INTO rooms VALUES (?, ?, ?)').run('room', 'Review', date);
    for (let j = 0; j < 3; j++) {
      const seat = 's' + j;
      db.prepare('INSERT INTO agents (id, name, instructions, selection, session_id, position) VALUES (?, ?, ?, NULL, ?, ?)').run('a' + j, 'Agent ' + j, 'Review reports', 'parent' + j, j);
      db.prepare('INSERT INTO room_members VALUES (?, ?, ?, ?, 0)').run('room', 'a' + j, seat, j);
      add(seat, { kind: 'session_created', title: 'Review', origin: { kind: 'room', roomId: 'room' } });
      add(seat, { kind: 'segment_started', system: 'Review reports', tools: [], summary: null });
      for (let i = 0; i < turns; i++) {
        const turnId = 't' + i;
        add(seat, { kind: 'turn_started', turnId, text: 'Please review this report', context: 'ok' });
        add(seat, {
          kind: 'assistant_message', turnId, content: [{ type: 'text', text: 'The summary of this report has been edited. '.repeat(15) }],
          usage: { contextTokens: 200, outputTokens: 120 }, model: 'fake', stopReason: 'end_turn',
        });
        add(seat, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
      }
    }
  })();
  return db.transaction(() => {
    const turnId = 'active';
    for (const seat of ['s0', 's1']) add(seat, { kind: 'turn_started', turnId, text: 'Run this', context: '' });
    add('s1', { kind: 'tool_call', turnId, callId: 'call', tool: 'run_command', input: { program: 'ls' }, access: 'needs_approval' });
    add('s1', { kind: 'waiting_approval', turnId, callId: 'call', reason: 'confirm' });
  });
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = Math.floor(rounds / 2);
  const median = (sorted[middle] + sorted[rounds - 1 - middle]) / 2;
  return { median, min: sorted[0], max: sorted.at(-1) };
}

async function compare(path, active) {
  const samples = [[], []];
  let expected;
  for (let i = -2; i < rounds; i++) {
    for (const j of i % 2 ? [1, 0] : [0, 1]) {
      const { url, token } = runs[j].daemon;
      const start = performance.now();
      const response = await fetch(url + '/v1/' + path, { headers: { Authorization: 'Bearer ' + token } });
      const body = await response.text();
      const elapsed = performance.now() - start;
      assert.equal(response.status, 200);
      expected ??= body;
      assert.equal(body, expected);
      if (i >= 0) samples[j].push(elapsed);
    }
  }
  const { room, status } = JSON.parse(expected);
  if (room) assert.deepEqual(room.members.map((member) => member.status), active ? ['running', 'waiting_approval', 'idle'] : ['idle', 'idle', 'idle']);
  else assert.equal(status, active ? 'waiting_approval' : 'idle');
  const [before, after] = samples.map(stats);
  console.log({ turns, rounds, active, path, before, after, savedMs: before.median - after.median, speedup: before.median / after.median });
}

try {
  for (const build of builds) {
    const load = (file) => import(pathToFileURL(resolve(build, file)));
    const { startDaemon } = await load('daemon.js');
    const { openDatabase } = await load('db.js');
    const home = mkdtempSync(join(root, 'home-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
    const daemon = await startDaemon(home);
    const run = { daemon };
    runs.push(run);
    run.db = openDatabase(join(home, 'agentd.sqlite'));
    run.activate = seed(run.db);
  }
  for (const active of [false, true]) {
    if (active) for (const run of runs) run.activate();
    for (const path of ['rooms/room', 'sessions/s1']) await compare(path, active);
  }
} finally {
  for (const { db, daemon } of runs) {
    db?.close();
    await daemon.stop();
  }
  rmSync(root, { recursive: true, force: true });
}
