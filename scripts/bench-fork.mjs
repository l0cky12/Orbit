// Node 24: taskset -c 4 node scripts/bench-fork.mjs /path/to/baseline/dist ./dist [rounds] [--trace] [--thinking]
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [baseline, candidate, ...options] = process.argv.slice(2);
const rounds = options[0]?.startsWith('--') ? 5 : Number(options.shift() ?? 5);
assert(baseline && candidate && Number.isSafeInteger(rounds) && rounds > 0 && options.every((option) => option === '--trace' || option === '--thinking'),
  'Usage: node scripts/bench-fork.mjs BASELINE_DIST CANDIDATE_DIST [ROUNDS] [--trace] [--thinking]');

async function load(build, side) {
  assert(!existsSync(resolve(build, 'google/desktop-client.json')), 'Build without packaged OAuth credentials');
  const read = (file) => import(pathToFileURL(resolve(build, file)).href);
  const { startDaemon } = await read('daemon.js');
  const { openDatabase } = await read('db.js');
  const { skillProviders } = await read('providers.js');
  skillProviders.length = 0;
  const reads = [];
  if (options.includes('--trace')) {
    const { EventLog } = await read('events.js');
    for (const method of ['read', 'readForkPrefix']) {
      const original = EventLog.prototype[method];
      if (!original) continue;
      EventLog.prototype[method] = function (id, ...args) {
        const started = performance.now();
        const result = original.call(this, id, ...args);
        if (id === 'source') reads.push({ method, ms: performance.now() - started, events: result?.length ?? result?.events?.length ?? 0, view: result?.view?.length });
        return result;
      };
    }
  }
  return { side, startDaemon, openDatabase, reads };
}

function seed(db, turns, point) {
  const target = point === 'late' ? turns : 3;
  const insert = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const add = (body) => Number(insert.run('source', body.kind, JSON.stringify(body), '2026-12-21T12:00:00Z').lastInsertRowid);
  return db.transaction(() => {
    const selection = { provider: 'fake' };
    const origin = { kind: 'chat' };
    add({ kind: 'session_created', title: 'Source', origin, selection });
    const segment = { kind: 'segment_started', system: 'You are helpful.', tools: [], summary: null };
    add(segment);
    const expected = [{ kind: 'session_created', title: 'Copy', origin, selection }, segment];
    let targetSeq;
    for (let i = 1; i <= turns; i++) {
      const turnId = `t${i}`;
      const started = { kind: 'turn_started', turnId, text: `review ${i}`, context: '' };
      const content = [{ type: 'text', text: `reply ${i} ${'Check the status of the task. '.repeat(32)}` }];
      if (point === 'thinking' && i === target) content.unshift({ type: 'thinking', thinking: 'Check the status.', signature: 'synthetic-signature' });
      const reply = {
        kind: 'assistant_message', turnId, model: 'fake', stopReason: 'end_turn',
        content,
        usage: { contextTokens: i * 32, outputTokens: 120 },
      };
      const ended = { kind: 'turn_ended', turnId, status: 'completed', reason: '' };
      add(started);
      const seq = add(reply);
      add(ended);
      if (i <= target) expected.push(started, reply, ended);
      if (i === target) targetSeq = seq;
    }
    return { targetSeq, expected, selection };
  })();
}

async function run({ side, startDaemon, openDatabase, reads }, turns, point, round) {
  const home = mkdtempSync(join(tmpdir(), 'bench-fork-'));
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
    const db = openDatabase(join(home, 'agentd.sqlite'));
    const { targetSeq, expected, selection } = seed(db, turns, point);
    db.close();
    const { url, token, stop } = await startDaemon(home, { keychain: 'encrypted-file', presets: [] });
    try {
      async function api(path, body) {
        const response = await fetch(`${url}/v1/sessions/${path}`, {
          method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        });
        assert.equal(response.status, body ? 201 : 200, path);
        return response.json();
      }

      for (let sample = 0; sample < 4; sample++) {
        try {
          reads.length = 0;
          const start = performance.now();
          const copy = await api('source/fork', { title: 'Copy', at: { seq: targetSeq } });
          const post = performance.now();
          const { events } = await api(`${copy.id}/events`);
          const firstPage = performance.now();
          for (let after = events.at(-1).seq; after < copy.lastSeq; after = events.at(-1).seq) {
            const page = (await api(`${copy.id}/events?after=${after}`)).events;
            assert(page.at(-1)?.seq > after);
            events.push(...page);
          }
          const end = performance.now();
          const view = await api(copy.id);
          const viewEnd = performance.now();
          assert.deepEqual(view, copy);
          assert.equal(copy.status, 'idle');
          assert.equal(copy.title, 'Copy');
          assert.deepEqual(copy.selection, selection);
          assert.equal(events.at(-1).seq, copy.lastSeq);
          assert(events.every((event) => event.sessionId === copy.id));
          assert.deepEqual(events.map(({ seq, sessionId, at, ...body }) => body), expected);
          console.log(JSON.stringify({ side, turns, point, round, sample, post: post - start, firstPage: firstPage - start, whole: end - start, view: viewEnd - end, events: events.length, errors: 0, reads }));
        } catch (error) {
          console.log(JSON.stringify({ side, turns, point, round, sample, errors: 1 }));
          throw error;
        }
      }
    } finally {
      await stop();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const builds = [await load(baseline, 'baseline'), await load(candidate, 'candidate')];
const cases = options.includes('--thinking') ? [[3_000, 'thinking']] : [[20, 'early'], [3_000, 'early'], [3_000, 'late']];
for (let round = 0; round < rounds; round++) {
  const order = round % 2 ? builds.toReversed() : builds;
  for (const [turns, point] of cases) {
    for (const build of order) await run(build, turns, point, round);
  }
}
