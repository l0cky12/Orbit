// Run once per fresh process, e.g. node scripts/bench-memory.mjs dist 2000
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const build = process.argv[2];
const n = Number(process.argv[3]);
assert.ok([20, 1000, 2000].includes(n));
const { openDatabase } = await import(resolve(build, 'db.js'));
const { MemoryStore } = await import(resolve(build, 'memory.js'));
const { startDaemon } = await import(resolve(build, 'daemon.js'));
const home = mkdtempSync(join(tmpdir(), 'bench-memory-'));
const memoryTokenBudget = n === 1000 ? 1000 : 8000;
const persona = n === 1000 ? undefined : { id: 'test', instructions: '' };

function seed() {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0, memoryTokenBudget }));
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const insert = db.prepare(`INSERT INTO memories (text, category, scope, fact_key, session_id, call_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'api', ?, ?, ?)`);
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const text = 'Client ' + i + ' uses purple';
      const date = new Date(i).toISOString();
      insert.run(text, ['world', 'workstream', 'behavior', 'user_profile'][i % 4], persona && i < 1000 ? persona.id : null,
        text.toLowerCase() + '\n', String(i), date, date);
    }
  })();
  db.close();
}

const section = MemoryStore.prototype.section;
let timings = [];
MemoryStore.prototype.section = function (reader) {
  const start = performance.now();
  const result = section.call(this, reader);
  timings.push(performance.now() - start);
  return result;
};

try {
  seed();
  const daemon = await startDaemon(home);
  try {
    async function api(path, body) {
      const response = await fetch(daemon.url + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + daemon.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.ok(response.ok, response.statusText);
      return response.json();
    }
    for (let turn = 0; turn < 5; turn++) {
      const { id } = await api('sessions', { title: 'bench' });
      const path = 'sessions/' + id;
      timings = [];
      const start = performance.now();
      await api(path + '/messages', { text: 'hello', turnId: 'turn1', persona });
      let session;
      do {
        session = await api(path);
      } while (session.status !== 'idle');
      const elapsed = performance.now() - start;
      assert.equal(session.lastTurn?.status, 'completed');
      const { memory } = (await api(path + '/events')).events.find((event) => event.kind === 'segment_started');
      const hash = createHash('sha256').update(memory).digest('hex');
      console.log(JSON.stringify({ build, n, turn, elapsed, timings, hash }));
    }
  } finally {
    await daemon.stop();
  }
} finally {
  rmSync(home, { recursive: true });
}
