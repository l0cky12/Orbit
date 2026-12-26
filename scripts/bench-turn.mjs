// After building, run under flock once per fixture and daemon entry point.
// node scripts/bench-turn.mjs dist/main.js 2000
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { Agent, until } from './verify/harness.mjs';

const entry = resolve(process.argv[2]);
const turns = Number(process.argv[3]);
assert.ok(turns === 20 || turns === 2000);
const folder = mkdtempSync(join(tmpdir(), 'bench-turn-'));
const agent = new Agent({ entry, folder, config: {} });

async function measure(db) {
  const { id } = await agent.client.call('POST', '/v1/sessions', { title: 'benchmark' });
  const path = '/v1/sessions/' + id;
  const post = (turnId) => agent.client.call('POST', path + '/messages', { text: 'review this', turnId });
  await post('seed');
  await until('seed reply', async () => (await agent.client.call('GET', path)).lastTurn?.status === 'completed');
  const sample = db.prepare('SELECT body FROM events WHERE session_id = ? ORDER BY seq').all(id)
    .map(({ body }) => JSON.parse(body)).filter((event) => event.turnId === 'seed');
  const insert = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    for (let i = 1; i < turns; i++) {
      for (const event of sample) {
        const body = { ...event, turnId: 'turn' + i };
        if (body.kind === 'assistant_message') body.content = [{ type: 'text', text: 'A sample response. '.repeat(54) }];
        insert.run(id, body.kind, JSON.stringify(body), new Date().toISOString());
      }
    }
  })();
  const last = db.prepare('SELECT max(seq) AS seq FROM events');
  let cursor = last.get().seq;
  assert.equal(cursor, 2 + turns * 3);

  async function send(turnId, compact = false) {
    const start = performance.now();
    const read = async () => {
      const kinds = [];
      for await (const event of agent.client.events(null, cursor, AbortSignal.timeout(5000))) {
        assert.equal(event.seq, ++cursor);
        kinds.push(event.kind);
        if (event.kind !== 'segment_started') assert.equal(event.turnId, turnId);
        if (event.kind === 'turn_ended') {
          const ms = performance.now() - start;
          assert.equal(event.status, 'completed');
          assert.deepEqual(kinds, ['turn_started', ...(compact ? ['segment_started'] : []), 'assistant_message', 'turn_ended']);
          return ms;
        }
      }
      assert.fail('stream closed early');
    };
    const [elapsed] = await Promise.all([read(), post(turnId)]);
    return elapsed;
  }

  // The first real reply updates usage, triggering compaction on the next large turn.
  await send('usage');
  await send('prepare', turns === 2000);
  await agent.shutDown();
  await agent.boot();
  const cold = await send('cold');
  const warm = [];
  for (let i = 0; i < 6; i++) warm.push(await send('warm' + i));
  await agent.shutDown();
  assert.equal(last.get().seq, cursor);
  console.log(JSON.stringify({ entry, turns, cold, warm }));
}

try {
  await agent.boot();
  const db = new Database(join(agent.home, 'agentd.sqlite'));
  try {
    await measure(db);
  } finally {
    db.close();
  }
} finally {
  await agent.shutDown();
  rmSync(folder, { recursive: true, force: true });
}
