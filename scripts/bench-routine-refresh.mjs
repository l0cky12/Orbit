// After building both roots with Node 24: taskset -c 3 node scripts/bench-routine-refresh.mjs BASE CANDIDATE [samples] [direct|network|profile] [fixture]
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as forward } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const importBuilt = (root, file) => import(pathToFileURL(join(root, 'dist', file)));
const ids = ['routine-a', 'routine-b', 'routine-c', 'routine-d'];
const day = '2025-01-01T00:00:00.000Z';
const head = 'Completed routine preview';
const longReply = head + '\n' + 'Historical report paragraph. '.repeat(1150);
const listPath = '/v1/routines?capabilities=1';
const runsPath = '/v1/routine-runs?' + ids.map((id) => 'routine=' + id).join('&');

async function daemon(root, home) {
  os.homedir = () => home;
  syncBuiltinESMExports();
  const { startDaemon } = await importBuilt(root, 'daemon.js');
  const agent = await startDaemon(home, { keychain: 'encrypted-file', cliFolders: [] });
  if (global.gc) global.gc();
  process.send({ url: agent.url, before: process.memoryUsage() });
  process.on('message', async (message) => {
    if (message === 'memory') {
      global.gc();
      process.send(process.memoryUsage());
    } else {
      await agent.stop();
      process.disconnect();
    }
  });
}

function seed(openDatabase, home, fixture) {
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const routine = db.prepare('INSERT INTO routines VALUES (?, ?, ?, ?, 1, NULL, ?, ?)');
  const run = db.prepare('INSERT INTO routine_runs (id, routine_id, trigger, scheduled_for, started_at, session_id) VALUES (?, ?, ?, ?, ?, ?)');
  const event = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const expected = Object.fromEntries(ids.map((id) => [id, []]));
  const counts = fixture === 'ordinary' ? [25, 25, 25, 25] : [5000, 125, 125, 125];
  db.transaction(() => {
    for (const [group, id] of ids.entries()) {
      routine.run(id, id, 'Check this routine', '{"kind":"interval","everySeconds":3600}', day, day);
      const count = counts[group];
      for (let index = 0; index < count; index++) {
        const turnId = id + '-run-' + index;
        const sessionId = id + '-session-' + index;
        const at = new Date(Date.parse(day) + index * 3600000).toISOString();
        run.run(turnId, id, 'schedule', at, at, sessionId);
        const text = fixture === 'deep-long' && index >= count - 100 ? longReply : head;
        for (const body of [
          { kind: 'session_created', title: 'Routine: ' + id, origin: { kind: 'cron', jobId: id, scheduledFor: at } },
          { kind: 'turn_started', turnId, text: 'Check this routine', context: '' },
          { kind: 'segment_started', system: 'Record the result', tools: [], summary: null },
          { kind: 'assistant_message', turnId, content: [{ type: 'text', text }], stopReason: 'end_turn', usage: { contextTokens: 80, outputTokens: Math.ceil(text.length / 4) }, model: 'fake' },
          { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
        ]) event.run(sessionId, body.kind, JSON.stringify(body), at);
        if (index >= count - 100) expected[id].unshift({ id: turnId, routineId: id, trigger: 'schedule', scheduledFor: at, startedAt: at, sessionId, outcome: 'completed', reason: '', reply: head });
      }
    }
  })();
  db.close();
  return { expected, counts };
}

async function network(url) {
  let drop = false;
  const endpoint = new URL(url);
  const server = createServer(async (incoming, outgoing) => {
    if (drop) {
      drop = false;
      incoming.socket.destroy();
      return;
    }
    await pause(20);
    const upstream = forward(new URL(incoming.url, endpoint), {
      method: incoming.method,
      headers: { ...incoming.headers, host: endpoint.host },
    }, async (response) => {
      await pause(20);
      if (outgoing.destroyed) {
        response.destroy();
        return;
      }
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + server.address().port, drop: () => { drop = true; }, close: () => server.close() };
}

async function sample(root, home, expected, mode, label, index) {
  const child = fork(fileURLToPath(import.meta.url), ['daemon', root, home], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache') },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    execArgv: ['--expose-gc', ...(mode === 'profile' ? ['--cpu-prof', '--cpu-prof-interval=500', '--cpu-prof-name=' + label + '.cpuprofile'] : [])],
  });
  const exited = once(child, 'exit');
  let proxy;
  try {
    const receive = () => once(child, 'message', { signal: AbortSignal.timeout(30000) });
    const [{ url, before }] = await receive();
    if (mode === 'network') proxy = await network(url);
    const token = readFileSync(join(home, 'token'), 'utf8').trim();
    const request = async (path, method = 'GET', status = 200, endpoint = proxy?.url ?? url) => {
      const response = await fetch(endpoint + path, {
        method,
        headers: { authorization: 'Bearer ' + token, ...(proxy && { connection: 'close' }) },
        signal: AbortSignal.timeout(7000),
      });
      assert.equal(response.status, status, path);
      const raw = await response.text();
      return { json: JSON.parse(raw), bytes: Buffer.byteLength(raw) };
    };
    assert.deepEqual((await request('/v1/health')).json, { status: 'ok' });
    const times = {};
    const refresh = async (phase) => {
      const start = performance.now();
      const list = await request(listPath);
      const afterList = performance.now();
      const runs = await request(runsPath);
      const end = performance.now();
      assert.equal(list.json.batchHistories, true);
      assert.deepEqual(list.json.routines.map(({ id, paused }) => [id, paused]), ids.map((id) => [id, true]));
      assert.deepEqual(runs.json, { histories: expected });
      times[phase] = { ms: end - start, listMs: afterList - start, historiesMs: end - afterList, bytes: list.bytes + runs.bytes };
    };
    await refresh('cold');
    await refresh('unchanged');
    if (mode === 'profile') for (let repeat = 0; repeat < 16; repeat++) await refresh('profile');
    let drops = 0;
    if (proxy) {
      proxy.drop();
      await assert.rejects(request(listPath), TypeError);
      drops++;
      await refresh('reconnected');
    }
    const measured = receive();
    child.send('memory');
    const [after] = await measured;
    const id = ids[0];
    const started = performance.now();
    const { json: run } = await request('/v1/routines/' + id + '/run', 'POST', 202);
    const runNowMs = performance.now() - started;
    assert.match(run.sessionId, /^[\da-f-]+$/);
    assert.deepEqual([run.routineId, run.trigger, run.outcome], [id, 'manual', 'running']);
    let events;
    do {
      ({ json: { events } } = await request('/v1/sessions/' + run.sessionId + '/events'));
      if (events.some(({ kind }) => kind === 'turn_ended')) break;
      await pause(2);
    } while (performance.now() - started < 5000);
    const runCompleteMs = performance.now() - started;
    assert.deepEqual(events.filter(({ kind }) => kind === 'turn_ended').map(({ turnId, status }) => [turnId, status]), [[run.id, 'completed']]);
    assert.deepEqual(events.filter(({ kind }) => kind === 'assistant_message').map(({ content }) => content[0].text), ['ok']);
    expected[id].unshift({ ...run, outcome: 'completed', reply: 'ok' });
    expected[id] = expected[id].slice(0, 100);
    await refresh('dirty');
    await refresh('afterDirty');
    child.send('stop');
    assert.deepEqual(await exited, [0, null]);
    return { index, ...times, runNowMs, runCompleteMs, memory: { before, after }, drops, errors: 0, committedRunEvents: events.length };
  } finally {
    proxy?.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
  }
}

async function bench([baseline, candidate, samples = '5', mode = 'direct', onlyFixture]) {
  assert(baseline && candidate && Number.isInteger(+samples) && +samples > 0);
  assert(['direct', 'network', 'profile'].includes(mode));
  const fixtures = ['ordinary', 'deep-short', 'deep-long'];
  assert(onlyFixture === undefined || fixtures.includes(onlyFixture));
  const builds = [baseline, candidate].map((root) => resolve(root));
  const { openDatabase } = await importBuilt(builds[0], 'db.js');
  let failures = 0;
  for (let index = 1; index <= +samples; index++) {
    for (const fixture of onlyFixture ? [onlyFixture] : fixtures) {
      for (const side of index % 2 ? [0, 1] : [1, 0]) {
        const build = ['baseline', 'candidate'][side];
        const home = mkdtempSync(join(os.tmpdir(), 'bench-routine-refresh-'));
        try {
          writeFileSync(join(home, 'config.json'), '{"port":0,"provider":{"kind":"fake"}}');
          const { expected, counts } = seed(openDatabase, home, fixture);
          const result = await sample(builds[side], home, expected, mode, [mode, fixture, build, index].join('-'), index);
          console.log(JSON.stringify({ mode, fixture, build, counts, ...result }));
        } catch (error) {
          failures++;
          console.log(JSON.stringify({ mode, fixture, build, index, error: error.message }));
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      }
    }
  }
  if (failures) process.exitCode = 1;
}

const args = process.argv.slice(2);
if (args[0] === 'daemon') await daemon(args[1], args[2]);
else await bench(args);
