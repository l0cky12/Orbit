// Build both revisions, then run with their dist directories as the two arguments.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import { EOL, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { json } from 'node:stream/consumers';
import { setImmediate as immediate, setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const [baseline, candidate, size, channel, iteration] = process.argv.slice(2);
assert.ok(baseline && candidate, 'pass baseline and candidate dist directories');
if (!size) {
  const fixtures = mkdtempSync(join(tmpdir(), 'approval-fixtures-'));
  try {
    for (let round = 0; round < 5; round++) {
      for (const [fixture, delivery] of [['ordinary', 'local'], ['large', 'local'], ['large', 'slow'], ['large', 'off']]) {
        const order = round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
        for (const build of order) {
          const result = execFileSync(process.execPath, [
            ...process.execArgv, process.argv[1], build === 'baseline' ? baseline : candidate, build, fixture, delivery, String(round), fixtures,
          ], { encoding: 'utf8', timeout: 120_000 });
          process.stdout.write(result);
        }
      }
    }
  } finally {
    rmSync(fixtures, { recursive: true });
  }
  process.exit(0);
}

const load = (name) => import(pathToFileURL(resolve(baseline, name + '.js')).href);
const { openDatabase } = await load('db');
const { EventLog } = await load('events');
const { createApi, listen } = await load('http');
const { Notifications } = await load('notifications/notifications');
const { addNotificationRoutes } = await load('notifications/routes');
const { Registration } = await load('notifications/registration');
const { Secrets } = await load('secrets');

const home = mkdtempSync(join(tmpdir(), 'approval-readiness-'));
const path = join(home, 'agentd.sqlite');
const payload = 'A saved result from an ordinary tool response. '.repeat(32);
const title = 'Project chat';
const topic = 'skydocked-0123456789abcdef';
const phone = '00000000-0000-4000-8000-000000000001';
const secret = 'synthetic-tool-secret';
const token = 'synthetic-benchmark-token';
const secrets = new Secrets({ fixture: secret });
const errors = [];
const logger = { error: (message) => errors.push(message) };
const [sessions, turns] = size === 'large' ? [500, 2000] : [20, 20];
const fixtures = process.argv[7];
const fixturePath = fixtures && join(fixtures, size + '.sqlite');
const seededAlready = fixturePath && existsSync(fixturePath);
if (seededAlready) copyFileSync(fixturePath, path);
let db = openDatabase(path);
let notifications, webhook, api;
let agent = new Agent({ keepAlive: true });
let start, observed, webMessage, allowDrop;
let readMs = 0, selectedRows = 0;

function call(url, body) {
  return new Promise((done, fail) => {
    const req = request(url, {
      agent, method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    }, (response) => {
      json(response).then((data) => done({ status: response.statusCode, data }), fail);
    });
    req.on('error', fail);
    req.end(body && JSON.stringify(body));
  });
}

try {
  const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const add = (session, event) => insert.run(session, event.kind, JSON.stringify(event), '2026-01-01T00:00:00.000Z');
  if (!seededAlready) db.transaction(() => {
    for (let chat = 0; chat < sessions; chat++) {
      const session = 'chat-' + chat;
      add(session, { kind: 'session_created', title, origin: { kind: 'chat' } });
      for (let n = 0; n < (chat === 0 ? turns : 15); n++) {
        const turnId = 'old-' + n;
        add(session, { kind: 'turn_started', turnId, text: 'Check project', context: payload,
          ...(n % 25 === 0 && { persona: { id: 'project-bot', instructions: 'Help with the project.' } }) });
        if (chat === 0 && n % 2 === 0) {
          add(session, { kind: 'tool_call', turnId, callId: turnId, tool: 'read_file', input: { context: payload }, access: 'needs_approval' });
          add(session, { kind: 'waiting_approval', turnId, callId: turnId, reason: 'reads a file' });
          add(session, { kind: 'approval_decided', turnId, callId: turnId, decision: 'deny', note: '' });
        }
        add(session, { kind: 'assistant_message', turnId, content: [{ type: 'text', text: payload }], stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'fake' });
        add(session, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
      }
    }
  })();
  const eventCount = () => db.prepare('SELECT count(*) AS n FROM events').get().n;
  const seeded = eventCount();
  db.close();
  if (fixturePath && !seededAlready) copyFileSync(path, fixturePath);
  db = openDatabase(path);
  const log = new EventLog(db, secrets);
  if (process.env.TRACE_APPROVALS) {
    for (const method of ['read', 'readForApproval']) {
      if (!log[method]) continue;
      const read = log[method].bind(log);
      log[method] = (...args) => {
        const before = performance.now();
        const rows = read(...args);
        readMs += performance.now() - before;
        selectedRows += rows.length;
        return rows;
      };
    }
  }
  notifications = new Notifications({ home, db, log, secrets, apns: null, logger });
  let webhookUrl;
  if (channel === 'slow') {
    webhook = createServer(async (incoming, response) => {
      webMessage = await json(incoming);
      observed = performance.now() - start;
      await Promise.all([sleep(100), allowDrop.promise]);
      response.destroy();
    });
    webhookUrl = (await listen(webhook, 0)) + '/' + topic;
  }
  if (channel !== 'off') notifications.register(phone, Registration.parse({ showPreview: true, ...(webhookUrl && { webhook: webhookUrl }) }));
  api = createApi({ token, log, secrets, logger, providers: { selection: Registration }, writing: (_method, _url, handle) => handle() });
  addNotificationRoutes(api, notifications);
  const url = await listen(api, 0);
  const health = url + '/v1/health';
  const collect = async (shown = []) => {
    const { status, data } = await call(url + '/v1/notifications/devices/' + phone + '/collect', { shown });
    if (channel === 'off') {
      assert.equal(status, 404);
      return null;
    }
    assert.equal(status, 200);
    return data.waiting;
  };
  const assertHealthy = (reply) => assert.deepEqual(reply, { status: 200, data: { status: 'ok' } });
  assertHealthy(await call(health));

  for (let action = 0; action < 2; action++) {
    if (action) {
      log.append('chat-0', [
        { kind: 'approval_decided', turnId: 'new-0', callId: 'new-0', decision: 'deny', note: '' },
        { kind: 'turn_ended', turnId: 'new-0', status: 'cancelled', reason: '' },
      ]);
      await immediate();
    }
    observed = undefined;
    allowDrop = Promise.withResolvers();
    readMs = selectedRows = 0;
    const id = 'new-' + action;
    const link = 'orbit://card/chat-0.' + id;
    const body = 'Needs your approval: write_file writes a file';
    const foregroundStart = performance.now();
    const foreground = call(health).then((reply) => {
      assertHealthy(reply);
      return performance.now() - foregroundStart;
    });
    start = performance.now();
    log.append('chat-0', [
      { kind: 'turn_started', turnId: id, text: 'Update project', context: '' },
      { kind: 'tool_call', turnId: id, callId: id, tool: 'write_file', input: { sample: secret }, access: 'needs_approval' },
      { kind: 'waiting_approval', turnId: id, callId: id, reason: 'writes a file' },
    ]);
    const appendMs = performance.now() - start;
    await immediate();
    let waiting = await collect();
    if (channel === 'slow') {
      allowDrop.resolve();
      assert.deepEqual(waiting, []);
      while (waiting.length === 0 && performance.now() - start < 15_000) {
        await sleep(5);
        waiting = await collect();
      }
      assert.deepEqual(webMessage, { topic, title, message: body, click: link, priority: 4 });
    }
    const readyMs = performance.now() - start;
    const foregroundMs = await foreground;
    if (channel === 'off') assert.equal(waiting, null);
    else {
      assert.equal(waiting.length, 1);
      assert.deepEqual(waiting[0].message, {
        kind: 'approval', title, body, link, sessionId: 'chat-0',
        collapseId: createHash('sha256').update('chat-0 ' + id).digest('hex').slice(0, 32),
      });
      agent.destroy();
      agent = new Agent({ keepAlive: true });
      assert.deepEqual(await collect(), waiting);
      assert.deepEqual(await collect([waiting[0].entry]), []);
    }
    assert.equal(eventCount(), seeded + 3 + 5 * action);
    assert.deepEqual(errors, channel === 'slow' ? Array(action + 1).fill('a notification could not be sent over this channel') : []);
    process.stdout.write(JSON.stringify({
      build: candidate, size, channel, iteration: Number(iteration), action, seeded, appendMs, foregroundMs, readyMs,
      senderMs: observed, networkFailures: errors.length, selectedRows, readMs,
    }) + EOL);
  }
} finally {
  agent.destroy();
  api?.close();
  webhook?.closeAllConnections();
  webhook?.close();
  notifications?.close();
  db.close();
  rmSync(home, { recursive: true });
}
