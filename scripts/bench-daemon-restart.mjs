// Build both checkouts with npm run build. Run with Node 24 on a quiet CPU.
// taskset -c 4 node scripts/bench-daemon-restart.mjs /path/to/base /path/to/candidate 10
// Append "trace" to count and time open-turn queries in a separate diagnostic run.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const importBuild = (root, file) => import(pathToFileURL(join(root, 'dist', file)));
const script = fileURLToPath(import.meta.url);
const stamp = '2026-01-01T00:00:00.000Z';

function seed(openDatabase, path, populate) {
  const db = openDatabase(path);
  try {
    const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    const add = (session, body) => Number(insert.run(session, body.kind, JSON.stringify(body), stamp).lastInsertRowid);
    return db.transaction(() => populate(add))();
  } finally {
    db.close();
  }
}

function seedHistory(openDatabase, path, sessions) {
  return seed(openDatabase, path, (add) => {
    let rows = 0;
    for (let number = 0; number < sessions; number++) {
      const id = 'history-' + number;
      add(id, { kind: 'session_created', title: 'Synthetic chat', origin: { kind: 'chat' } });
      add(id, { kind: 'segment_started', system: '', tools: [], summary: null });
      for (let index = 0; index < 66; index++) {
        const turnId = 'history-turn-' + index;
        add(id, { kind: 'turn_started', turnId, text: 'A historical message for the startup fixture', context: '' });
        add(id, { kind: 'assistant_message', turnId, content: [{ type: 'text', text: 'A completed historical reply' }], usage: { contextTokens: 100, outputTokens: 10 }, stopReason: 'end_turn', model: 'fake' });
        rows = add(id, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
      }
    }
    return rows;
  });
}

async function daemon(root, home, trace) {
  os.homedir = () => home;
  syncBuiltinESMExports();
  const { startDaemon } = await importBuild(root, 'daemon.js');
  const scans = [];
  if (trace) {
    const { EventLog } = await importBuild(root, 'events.js');
    const query = EventLog.prototype.sessionsWithOpenTurn;
    EventLog.prototype.sessionsWithOpenTurn = function () {
      const start = performance.now();
      const ids = query.call(this);
      scans.push({ ms: performance.now() - start, ids });
      return ids;
    };
  }
  const running = await startDaemon(home, { keychain: 'encrypted-file', cliFolders: [] });
  process.send({ scans, startupCpu: process.cpuUsage() });
  await once(process, 'message');
  await running.stop();
  process.disconnect();
}

async function launch(ApiClient, root, home, turnId, after, trace) {
  const start = performance.now();
  const child = fork(script, ['--daemon', root, home, ...(trace ? ['trace'] : [])], {
    env: {
      NODE_ENV: 'production',
      PATH: process.env.PATH,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_CACHE_HOME: join(home, 'cache'),
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    execArgv: [],
  });
  const exited = once(child, 'exit');
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  try {
    const [ready] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15_000) }),
      exited.then(([code, signal]) => { throw new Error('daemon exited before startup: ' + (signal || code)); }),
    ]);
    const client = ApiClient.fromHome(home);
    assert.deepEqual(await client.call('GET', '/v1/health'), { status: 'ok' });
    const healthMs = performance.now() - start;
    const events = [];
    for await (const event of client.events(turnId, after, AbortSignal.timeout(10_000))) {
      events.push(event);
      if (event.kind === 'turn_ended') break;
    }
    const recoveredMs = performance.now() - start;
    assert.deepEqual(events.map(({ kind }) => kind), ['segment_started', 'assistant_message', 'turn_ended']);
    assert.deepEqual(events[1].content, [{ type: 'text', text: 'ok' }]);
    assert.deepEqual([events[2].turnId, events[2].status], [turnId, 'completed']);
    const saved = await client.call('GET', '/v1/sessions/' + turnId + '/events?after=' + after);
    assert.deepEqual(events, saved.events);
    child.send('stop');
    const [code, signal] = await closed;
    assert.equal(code, 0, String(signal));
    assert(!stderr.includes('"level":"error"'), stderr);
    return { healthMs, recoveredMs, afterHealthMs: recoveredMs - healthMs, events: events.length, errors: 0, ...ready };
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await closed;
    }
  }
}

async function compare([base, candidate, samples = '5', mode]) {
  assert(base && candidate && /^\d+$/.test(samples) && Number(samples) > 0 && (!mode || mode === 'trace'),
    'usage: node scripts/bench-daemon-restart.mjs BASE_CHECKOUT CANDIDATE_CHECKOUT [PAIRS] [trace]');
  const roots = { base: resolve(base), candidate: resolve(candidate) };
  const { openDatabase } = await importBuild(roots.base, 'db.js');
  const { ApiClient } = await importBuild(roots.base, 'client.js');
  const folder = mkdtempSync(join(os.tmpdir(), 'bench-daemon-restart-'));
  try {
    for (const [size, sessions] of [['ordinary', 25], ['huge', 1500]]) {
      const template = join(folder, size + '.sqlite');
      const historyRows = seedHistory(openDatabase, template, sessions);
      for (let pair = 0; pair < Number(samples); pair++) {
        const sides = pair % 2 === 0 ? ['base', 'candidate'] : ['candidate', 'base'];
        const homeFor = (side) => join(folder, [size, pair, side].join('-'));
        for (const side of sides) {
          const home = homeFor(side);
          mkdirSync(home);
          writeFileSync(join(home, 'config.json'), '{"port":0,"provider":{"kind":"fake"}}');
          copyFileSync(template, join(home, 'agentd.sqlite'));
        }
        for (const stage of ['first', 'restart']) {
          for (const side of stage === 'first' ? sides : sides.toReversed()) {
            const home = homeFor(side);
            const turnId = 'recover-' + stage;
            const after = seed(openDatabase, join(home, 'agentd.sqlite'), (add) => {
              add(turnId, { kind: 'session_created', title: 'Resume verification', origin: { kind: 'chat' } });
              return add(turnId, { kind: 'turn_started', turnId, text: 'Recover this turn', context: '' });
            });
            const metrics = await launch(ApiClient, roots[side], home, turnId, after, mode === 'trace');
            console.log(JSON.stringify({ size, historyRows, pair: pair + 1, side, stage, ...metrics }));
          }
        }
        for (const side of sides) rmSync(homeFor(side), { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === '--daemon') await daemon(...args);
else await compare([command, ...args]);
