import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { Agent, root, until } from './verify/harness.mjs';

// Run with the baseline daemon entry and, optionally, a directory of bundled mobile modules.
if (!process.argv[2]) throw new Error('Usage: node scripts/session-replay.mjs BASE/main.js [MOBILE_BUNDLE_DIR]');
const folder = mkdtempSync(join(tmpdir(), 'session-replay-'));
const candidate = join(root, 'dist/main.js');
const agentFor = (entry) => new Agent({ entry, folder, config: {} });

async function fixture(turns) {
  const agent = agentFor(candidate);
  await agent.boot();
  const db = new Database(join(agent.home, 'agentd.sqlite'));
  try {
    const { id } = await agent.client.call('POST', '/v1/sessions', { title: 'benchmark' });
    const path = '/v1/sessions/' + id;
    await agent.client.call('POST', path + '/messages', { text: 'describe this report', turnId: 'seed' });
    await until('reply', async () => (await agent.client.call('GET', path)).lastTurn?.status === 'completed');
    const rows = db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY seq').all(id);
    const sample = rows.filter((row) => JSON.parse(row.body).turnId === 'seed');
    for (let i = 1; i < turns; i++) {
      for (const row of sample) {
        const body = { ...JSON.parse(row.body), turnId: 'turn' + i };
        if (body.kind === 'assistant_message') body.content = [{ type: 'text', text: 'A sample response. '.repeat(54) }];
        rows.push({ ...row, seq: rows.length + 1, body: JSON.stringify(body) });
      }
    }
    return { id, path, rows, turns };
  } finally {
    db.close();
    await agent.shutDown();
  }
}

async function seed(agent, rows) {
  await agent.boot();
  const db = new Database(join(agent.home, 'agentd.sqlite'));
  try {
    const insert = db.prepare('INSERT INTO events VALUES (@seq, @session_id, @kind, @body, @created_at)');
    db.transaction(() => {
      for (const row of rows) insert.run(row);
    })();
  } finally {
    db.close();
    await agent.shutDown();
  }
}

async function measure(agent, { id, path, rows }) {
  const result = {};
  const last = rows.at(-1).seq;
  const expected = rows.map((row) => ({ ...JSON.parse(row.body), seq: row.seq, sessionId: id, at: row.created_at }));
  const tail = expected.slice(-3);
  async function stream(key, after, count, slow = false) {
    const events = [];
    const start = performance.now();
    for await (const event of agent.client.events(id, after, AbortSignal.timeout(30000))) {
      events.push(event);
      if (events.length === count) break;
      if (slow && events.length % pauseEvery === 0) await sleep(20);
    }
    if (key) result[key] = performance.now() - start;
    assert.equal(events.length, count);
    return events;
  }
  const pauseEvery = Math.min(100, Math.floor(rows.length / 3));
  const page = (after) => agent.client.call('GET', path + '/events?after=' + after);
  await agent.boot();
  try {
    assert.deepEqual(await stream('coldSSE', last - 3, 3), tail);
    await stream(null, last - 3, 3);
    assert.deepEqual(await stream('warmSSE', last - 3, 3), tail);
    await agent.shutDown();
    await agent.boot();
    for (const key of ['coldGET', 'warmGET']) {
      if (key === 'warmGET') await page(last - 3);
      const start = performance.now();
      const response = await page(last - 3);
      result[key] = performance.now() - start;
      assert.deepEqual(response.events, tail);
    }
    const pages = [];
    const start = performance.now();
    while (pages.length < rows.length) {
      const { events } = await page(pages.at(-1)?.seq ?? 0);
      assert.ok(events.length && events.length <= 200);
      pages.push(...events);
    }
    result.pages = performance.now() - start;
    assert.deepEqual(pages, expected);
    assert.deepEqual(await stream('full', 0, rows.length), expected);
    const partial = await stream('slow', 0, rows.length - 3, true);
    const rest = await stream('resume', partial.at(-1).seq, 3);
    assert.deepEqual([...partial, ...rest], expected);
    return result;
  } finally {
    await agent.shutDown();
  }
}

async function mobile(agent, data) {
  const bundle = (name) => import(pathToFileURL(resolve(process.argv[3], name)));
  const { DaemonClient } = await bundle('api/client.mjs');
  const { readConversation } = await bundle('backup/conversations.mjs');
  const times = {};
  await agent.boot();
  try {
    const token = readFileSync(join(agent.home, 'token'), 'utf8').trim();
    for (const delay of [0, 20]) {
      let calls = 0;
      const client = new DaemonClient({
        url: agent.url, token, randomBytes,
        fetch: async (...args) => {
          calls++;
          if (delay) await sleep(delay);
          return fetch(...args);
        },
      });
      const start = performance.now();
      const conversation = await readConversation(client, { id: data.id, title: 'benchmark', lastSeq: data.rows.at(-1).seq });
      times['mobile' + delay] = performance.now() - start;
      assert.equal(calls, 2 * Math.ceil(data.rows.length / 200));
      assert.equal(conversation.items.filter((item) => item.kind === 'text').length, data.turns * 2);
      data.reference ??= conversation;
      assert.deepEqual(conversation, data.reference);
    }
    return times;
  } finally {
    await agent.shutDown();
  }
}

const run = process.argv[3] ? mobile : measure;
try {
  for (const turns of [20, 2000]) {
    const data = await fixture(turns);
    console.log({ turns, events: data.rows.length, node: process.version });
    const agents = [agentFor(resolve(process.argv[2])), agentFor(candidate)];
    for (const agent of agents) await seed(agent, data.rows);
    const samples = [[], []];
    for (let round = 0; round < 7; round++) {
      for (const index of round % 2 ? [1, 0] : [0, 1]) samples[index].push(await run(agents[index], data));
    }
    for (const key of Object.keys(samples[0][0])) {
      const [base, next] = samples.map((runs) => runs.map((run) => run[key]).sort((a, b) => a - b));
      const summary = (values) => [values[3], values[0], values[6]].map((n) => n.toFixed(2)).join('/');
      console.log(key, summary(base), summary(next), (base[3] - next[3]).toFixed(2) + 'ms', (base[3] / next[3]).toFixed(2) + 'x');
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
