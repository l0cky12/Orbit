// Node 24. Pass two built dist directories, then short, chat-heavy or card-heavy.
// taskset -c 5 node scripts/bench-question-cards.mjs /path/to/baseline/dist dist chat-heavy 6
// Pass trace or reconnect after the round count for separate diagnostic runs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [baseline, candidate, fixture = 'chat-heavy', count = '6', mode = 'timing'] = process.argv.slice(2);
const turns = { short: 20, 'chat-heavy': 3_000, 'card-heavy': 400 }[fixture];
const rounds = Number(count);
assert(baseline && candidate && turns && Number.isSafeInteger(rounds) && rounds > 0);
assert(['timing', 'trace', 'reconnect'].includes(mode));
assert(mode !== 'trace' || rounds === 1, 'trace expects one round');
const root = mkdtempSync(join(tmpdir(), 'bench-question-cards-'));
const source = join(root, 'seed.sqlite');
const date = '2026-12-21T12:00:00Z';
const question = {
  id: 'review', prompt: 'Review this now?', select: 'single', allowCustom: false,
  options: [{ id: 'yes', label: 'Yes', style: 'default' }, { id: 'no', label: 'No', style: 'default' }],
};
const path = '/v1/sessions/source/question-cards';
const dismissal = { state: 'dismissed' };
const answer = { state: 'answered', answers: [{ questionId: 'review', optionIds: ['yes'] }] };
const expected = [];
const load = (build, file) => import(pathToFileURL(resolve(build, file)).href);

function seed(db) {
  const insert = db.prepare("INSERT INTO events(session_id, kind, body, created_at) VALUES ('source', ?, ?, ?)");
  const add = (body) => insert.run(body.kind, JSON.stringify(body), date);
  return db.transaction(() => {
    add({ kind: 'session_created', title: 'Review', origin: { kind: 'chat' } });
    add({ kind: 'segment_started', system: 'Help review the task.', summary: null, tools: [] });
    for (let i = 1; i <= turns; i++) {
      const turnId = 'turn-' + i;
      add({ kind: 'turn_started', turnId, text: 'Review ' + i, context: '', ...(i === 3 && { card: { callId: 'card-2', ...dismissal } }) });
      add({ kind: 'assistant_message', turnId, content: [{ type: 'text', text: 'Review ' + i + ' ' + 'Check the status of the task. '.repeat(32) }], stopReason: 'end_turn', model: 'fake', usage: { contextTokens: 200, outputTokens: 120 } });
      if (i === 2 || i === turns - 2 || (fixture === 'card-heavy' && i % 3 === 0)) {
        const callId = 'card-' + i;
        add({ kind: 'tool_call', turnId, callId, tool: 'ask_question', input: { questions: [question] }, access: 'safe' });
        add({ kind: 'tool_result', turnId, callId, status: 'ok', output: 'Waiting for answer' });
        expected.push({ callId, turnId, questions: [question], state: i === 2 ? 'dismissed' : 'pending' });
      } else if (i % 10 === 0) {
        const callId = 'other-' + i;
        add({ kind: 'tool_call', turnId, callId, tool: 'other', input: {}, access: 'safe' });
        add({ kind: 'tool_result', turnId, callId, status: 'ok', output: 'Status checked. '.repeat(32) });
      }
      add({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
    }
    return db.prepare('SELECT count(*) AS n FROM events').get().n;
  })();
}

async function reply(daemon, endpoint, payload) {
  return fetch(daemon.url + endpoint, {
    method: payload ? 'POST' : 'GET', body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000),
    headers: { authorization: 'Bearer ' + daemon.token, 'content-type': 'application/json' },
  });
}

function trace(EventLog, reads) {
  for (const name of ['read', 'readForView', 'readForQuestionCards']) {
    const method = EventLog.prototype[name];
    if (!method) continue;
    EventLog.prototype[name] = function (id, ...args) {
      const start = performance.now();
      const events = method.call(this, id, ...args);
      if (id === 'source') reads.push({ name, ms: performance.now() - start, events: events.length });
      return events;
    };
  }
}

async function throughProxy(daemon, run) {
  let drop = true;
  const proxy = createServer(async (request, response) => {
    const input = [];
    for await (const chunk of request) input.push(chunk);
    const upstream = await reply(daemon, request.url, JSON.parse(Buffer.concat(input)));
    const body = await upstream.text();
    await sleep(120);
    if (drop) {
      drop = false;
      response.destroy();
    } else {
      response.writeHead(upstream.status, { 'content-type': 'application/json' }).end(body);
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  try {
    await run({ ...daemon, url: 'http://127.0.0.1:' + proxy.address().port });
  } finally {
    proxy.closeAllConnections();
    await new Promise((done) => proxy.close(done));
  }
}

const dismissed = 'card-2';
const pending = 'card-' + (turns - 2);

async function runBuild(build, side, round, rows) {
  const { startDaemon } = await load(build, 'daemon.js');
  const { openDatabase } = await load(build, 'db.js');
  const reads = [];
  if (mode === 'trace') trace((await load(build, 'events.js')).EventLog, reads);
  const home = mkdtempSync(join(root, 'home-'));
  const database = join(home, 'agentd.sqlite');
  copyFileSync(source, database);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  const answered = { ...expected.find(({ callId }) => callId === pending), ...answer };

  async function measure(daemon, action, expectedReply, callId, payload) {
    reads.length = 0;
    const start = performance.now();
    const response = await reply(daemon, callId ? path + '/' + callId : path, payload);
    const body = await response.json();
    const ms = performance.now() - start;
    assert.equal(response.status, 200);
    assert.deepEqual(body, expectedReply);
    console.log(JSON.stringify({ fixture, rows, side, round, action, ms, status: response.status, ...(mode === 'trace' && { reads }) }));
  }

  const retry = (daemon, action) => measure(daemon, action, { result: 'already_settled', card: expected[0] }, dismissed, dismissal);
  const get = (daemon, action) => measure(daemon, action, { cards: expected });
  async function withDaemon(run) {
    const daemon = await startDaemon(home, { keychain: 'encrypted-file' });
    try {
      await run(daemon);
    } finally {
      await daemon.stop();
    }
  }

  if (mode === 'reconnect') {
    await withDaemon((daemon) => throughProxy(daemon, async (proxy) => {
      const start = performance.now();
      await assert.rejects(reply(proxy, path + '/' + pending, answer), (error) => error.cause?.code === 'UND_ERR_SOCKET');
      console.log(JSON.stringify({ fixture, rows, side, round, action: 'dropped-fresh', ms: performance.now() - start, dropped: 1 }));
      await measure(proxy, 'delayed-retry', { result: 'already_settled', card: answered }, pending, dismissal);
    }));
  } else {
    await withDaemon((daemon) => get(daemon, 'cold-get'));
    await withDaemon(async (daemon) => {
      await retry(daemon, 'cold-retry');
      for (let i = 0; i < 4; i++) {
        await get(daemon, 'warm-get');
        await retry(daemon, 'warm-retry');
      }
      await measure(daemon, 'fresh', { result: 'settled', card: answered }, pending, answer);
    });
  }

  const db = openDatabase(database);
  try {
    const events = db.prepare("SELECT body FROM events WHERE session_id = 'source' AND kind = 'turn_started' ORDER BY seq DESC").all();
    assert.equal(events.length, turns + 1);
    const turn = JSON.parse(events[0].body);
    assert.deepEqual(turn.card, { ...answer, callId: pending });
    const last = db.prepare("SELECT body FROM events WHERE session_id = 'source' ORDER BY seq DESC LIMIT 1").get();
    const end = JSON.parse(last.body);
    assert.deepEqual([end.kind, end.turnId, end.status], ['turn_ended', turn.turnId, 'completed']);
    console.log(JSON.stringify({ fixture, side, round, turnsAdded: events.length - turns, errors: 0 }));
  } finally {
    db.close();
  }
}

try {
  const { openDatabase } = await load(baseline, 'db.js');
  const db = openDatabase(source);
  let rows;
  try {
    rows = seed(db);
  } finally {
    db.close();
  }
  for (let round = 0; round < rounds; round++) {
    await runBuild(baseline, 'baseline', round, rows);
    await runBuild(candidate, 'candidate', round, rows);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
