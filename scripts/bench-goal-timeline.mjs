// Node 24. Pass baseline and candidate dist paths, turns, reply pattern, rounds, and mode.
// taskset -c 10 node scripts/bench-goal-timeline.mjs /path/to/baseline/dist dist 1000 distinct 5
// Use trace or reconnect instead of timing for separate diagnostic runs.
// Use memory-base or memory-candidate with one round to isolate a build's process memory.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [base, candidate, count = '1000', pattern = 'distinct', samples = '5', mode = 'timing'] = process.argv.slice(2);
const turns = Number(count);
const rounds = Number(samples);
const memorySide = { 'memory-base': 'base', 'memory-candidate': 'candidate' }[mode];
assert(base && candidate && Number.isSafeInteger(turns) && turns > 0 && Number.isSafeInteger(rounds) && rounds > 0);
assert(['distinct', 'same', 'sparse', 'mixed', 'none', 'tail-gap'].includes(pattern));
assert(memorySide ? rounds === 1 : ['timing', 'trace', 'reconnect'].includes(mode));

const sessionId = 'roster-chat';
const route = '/v1/goals/roster-goal';
const time = (i) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
function replyPlacement(i) {
  if (pattern === 'mixed') {
    if (i % 29 === 0) return 'after-end';
    if (i % 23 === 0) return 'blank';
    if (i % 17 === 0) return 'before-start';
    return i % 5 === 1 ? 'within-turn' : null;
  }
  if (pattern === 'none' || (pattern === 'tail-gap' && i === turns)) return null;
  if (pattern === 'sparse' && i > turns / 5 && i % 20 !== 0) return null;
  return 'within-turn';
}
const hasReport = (i) => ['before-start', 'within-turn'].includes(replyPlacement(i));
const answer = (i) => pattern === 'distinct' ? 'Roster ' + i : 'Roster confirmed';
const check = (i) => ({
  id: 'check:' + sessionId + ':check-' + i, kind: 'check', at: time(i),
  title: hasReport(i) ? answer(i) : 'Check completed',
  reference: { kind: 'session', sessionId, turnId: 'check-' + i },
});
const expected = {
  goal: {
    id: 'roster-goal', owner: 'local', source: { kind: 'chat', id: sessionId },
    outcome: 'Roster', nextStep: 'Check', trigger: 'Weekly', closedAt: null,
  },
  sourceTitle: 'Roster', unavailableSources: 0, schedule: null,
  lastChange: hasReport(1) ? check(pattern === 'distinct' ? turns : 1) : null,
  timeline: Array.from({ length: Math.min(turns, 20) }, (_, i) => check(turns - i)),
  pending: [], suggestion: null, evidence: null,
};

async function loadBuild(path, side) {
  const root = resolve(path);
  const dbPath = join(root, 'db.js');
  const { openDatabase } = await import(dbPath);
  const { startDaemon } = await import(join(root, 'daemon.js'));
  const { Goals } = await import(join(root, 'goals/goals.js'));
  const Database = createRequire(dbPath)('better-sqlite3');
  return { openDatabase, startDaemon, Goals, Database, side };
}

function seed({ openDatabase, Goals }, file) {
  const db = openDatabase(file);
  try {
    new Goals({ db });
    const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    const add = (i, kind, fields) => insert.run(sessionId, kind, JSON.stringify({ kind, ...fields }), time(i));
    db.transaction(() => {
      add(0, 'session_created', { title: 'Roster', origin: { kind: 'chat' } });
      for (let i = 1; i <= turns; i++) {
        const turnId = 'check-' + i;
        const placement = replyPlacement(i);
        const say = (text) => add(i, 'assistant_message', {
          turnId, content: [{ type: 'text', text }],
          stopReason: 'end_turn', usage: { contextTokens: 20, outputTokens: 3 }, model: 'fake',
        });
        if (placement === 'before-start') say(answer(i));
        add(i, 'turn_started', { turnId, text: 'Check the roster', context: '' });
        if (placement === 'within-turn' || placement === 'blank') say(placement === 'blank' ? '   ' : answer(i));
        add(i, 'turn_ended', { turnId, status: 'completed', reason: '' });
        if (placement === 'after-end') say('Reply after end');
      }
      db.prepare("INSERT INTO goals VALUES ('roster-goal', 'local', 'chat', ?, 'Roster', 'Check', 'Weekly', NULL)").run(sessionId);
    })();
    return {
      rows: db.prepare('SELECT count(*) FROM events').pluck().get(),
      sqlite: db.prepare('SELECT sqlite_version()').pluck().get(),
    };
  } finally {
    db.close();
  }
}

function traceChecks(Database, stages) {
  const prepare = Database.prototype.prepare;
  Database.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    if (!sql.includes('SELECT ended.session_id AS sessionId')) return statement;
    const iterate = statement.iterate.bind(statement);
    statement.iterate = (...params) => {
      const plan = prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...params).map(({ detail }) => detail);
      const stage = { rows: 0, ms: 0, plan };
      stages.push(stage);
      const iterator = iterate(...params);
      return (function* () {
        try {
          while (true) {
            const start = performance.now();
            const next = iterator.next();
            stage.ms += performance.now() - start;
            if (next.done) return;
            stage.rows++;
            yield next.value;
          }
        } finally {
          iterator.return();
        }
      })();
    };
    return statement;
  };
  return () => { Database.prototype.prepare = prepare; };
}

function request(origin, endpoint, token) {
  return fetch(origin + endpoint, {
    headers: { authorization: 'Bearer ' + token, connection: 'close' },
    signal: AbortSignal.timeout(120_000),
  });
}

async function reconnect(daemon, measure) {
  let drop = true;
  const proxy = createServer(async (incoming, outgoing) => {
    try {
      const upstream = await request(daemon.url, incoming.url, daemon.token);
      const body = await upstream.text();
      await sleep(120);
      if (drop) {
        drop = false;
        outgoing.destroy();
      } else {
        outgoing.writeHead(upstream.status, { 'content-type': 'application/json' }).end(body);
      }
    } catch {
      outgoing.writeHead(502).end();
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + proxy.address().port;
    await measure('dropped', origin);
    await measure('delayed-retry', origin);
  } finally {
    proxy.closeAllConnections();
    await new Promise((done) => proxy.close(done));
  }
}

async function runBuild(build, round, root, dataset) {
  const home = mkdtempSync(join(root, 'home-'));
  copyFileSync(join(root, 'seed.sqlite'), join(home, 'agentd.sqlite'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  const stages = [];
  const restore = mode === 'trace' ? traceChecks(build.Database, stages) : () => {};
  let daemon;
  async function measure(phase, origin = daemon.url) {
    stages.length = 0;
    const before = memorySide && { rssKiB: process.memoryUsage.rss() / 1024, peakKiB: process.resourceUsage().maxRSS };
    const startCpu = process.cpuUsage();
    const start = performance.now();
    const response = request(origin, route, daemon.token);
    if (phase === 'dropped') {
      await assert.rejects(response, (error) => error.cause?.code === 'UND_ERR_SOCKET');
      console.log(JSON.stringify({ mode, side: build.side, round, phase, turns, pattern, ms: performance.now() - start, dropped: 1 }));
      return;
    }
    const reply = await response;
    const body = await reply.json();
    const ms = performance.now() - start;
    const cpu = process.cpuUsage(startCpu);
    assert.equal(reply.status, 200);
    assert.deepEqual(body, expected);
    console.log(JSON.stringify({
      mode, side: build.side, round, phase, turns, pattern, ms, cpuMs: (cpu.user + cpu.system) / 1000,
      load: loadavg()[0], ...dataset, status: reply.status, checks: body.timeline.length,
      ...(mode === 'trace' && { stages }),
      ...(memorySide && { memory: { before, after: { rssKiB: process.memoryUsage.rss() / 1024, peakKiB: process.resourceUsage().maxRSS } } }),
    }));
  }
  try {
    daemon = await build.startDaemon(home, { keychain: 'encrypted-file' });
    if (mode === 'reconnect') {
      assert.equal((await request(daemon.url, route, 'invalid')).status, 401);
      assert.equal((await request(daemon.url, route + '-missing', daemon.token)).status, 404);
      await reconnect(daemon, measure);
    } else {
      await measure('first');
      await measure('warm');
    }
  } finally {
    restore();
    await daemon?.stop();
    rmSync(home, { recursive: true, force: true });
  }
}

const root = mkdtempSync(join(tmpdir(), 'bench-goal-timeline-'));
try {
  const builds = memorySide ? [await loadBuild(memorySide === 'base' ? base : candidate, memorySide)]
    : [await loadBuild(base, 'base'), await loadBuild(candidate, 'candidate')];
  const dataset = seed(builds[0], join(root, 'seed.sqlite'));
  for (let round = 1; round <= rounds; round++) {
    for (const build of round % 2 ? builds : [...builds].reverse()) await runBuild(build, round, root, dataset);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
