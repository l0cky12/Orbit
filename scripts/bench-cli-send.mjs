// Node 24, built dist paths. Usage: node scripts/bench-cli-send.mjs BEFORE AFTER [rounds] [calls] [rttMs] [historyTurns]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const [before, after, roundsArg = '5', callsArg = '12', rttArg = '80', historyArg = '5'] = process.argv.slice(2);
const [rounds, calls, rttMs, historyTurns] = [roundsArg, callsArg, rttArg, historyArg].map(Number);
assert(before && after && [rounds, calls, rttMs, historyTurns].every(Number.isSafeInteger));
assert(rounds > 0 && calls > 0 && calls < 50 && rttMs >= 0 && historyTurns >= 0);
const cold = process.env.BENCH_COLD === '1';
const trace = process.env.BENCH_TRACE === '1';
const modelDelayMs = Number(process.env.BENCH_MODEL_DELAY_MS ?? 0);
assert(Number.isFinite(modelDelayMs) && modelDelayMs >= 0);
const run = promisify(execFile);
const load = (dist, module) => import(pathToFileURL(resolve(dist, module + '.js')).href);
const id = 'benchmark-session';
const listing = 'fixture.txt';
const input = { path: 'fixture' };
const prompt = Array(calls).fill('call list_files ' + JSON.stringify(input)).join('\n');

function forward(from, to, delay, request) {
  const timers = new Set();
  let scheduled = 0;
  const schedule = (action, bytes = 0) => {
    const now = performance.now();
    scheduled = Math.max(now + delay, scheduled) + bytes * 1000 / (1024 * 1024);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!to.destroyed) action();
    }, scheduled - now);
    timers.add(timer);
  };
  from.on('data', (chunk) => {
    if (request && /^(GET|POST) /.test(chunk.subarray(0, 6).toString('ascii'))) {
      const end = chunk.indexOf('\r\n\r\n');
      assert(end > 0, 'expected the local Node client to write the whole request head together');
      const head = chunk.subarray(0, end).toString('latin1').replace(/^Host: 127\.0\.0\.2:/im, 'Host: 127.0.0.1:');
      chunk = Buffer.concat([Buffer.from(head, 'latin1'), chunk.subarray(end)]);
    }
    schedule(() => to.write(chunk), chunk.length);
  });
  from.on('end', () => schedule(() => to.end()));
  return () => { for (const timer of timers) clearTimeout(timer); };
}

async function relay(url) {
  const port = Number(new URL(url).port);
  const connections = new Set();
  const server = createServer({ allowHalfOpen: true }, (front) => {
    const back = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
    const stops = [forward(front, back, rttMs / 2, true), forward(back, front, rttMs / 2, false)];
    const close = () => {
      connections.delete(close);
      for (const stop of stops) stop();
      front.destroy();
      back.destroy();
    };
    connections.add(close);
    for (const socket of [front, back]) {
      socket.setNoDelay(true);
      socket.once('error', close);
      socket.once('close', () => { if (front.destroyed && back.destroyed) close(); });
    }
  });
  server.listen(port, '127.0.0.2');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.2:${port}`,
    async close() {
      for (const close of connections) close();
      server.close();
      await once(server, 'close');
    },
  };
}

function history(log) {
  const text = 'previous synthetic result '.repeat(32);
  log.append(id, [{ kind: 'session_created', title: 'CLI benchmark', origin: { kind: 'chat' } }]);
  for (let i = 0; i < historyTurns; i++) {
    const turnId = `history-${i}`;
    log.append(id, [
      { kind: 'turn_started', turnId, text, context: '' },
      { kind: 'assistant_message', turnId, content: [{ type: 'text', text }], stopReason: 'end_turn', usage: { contextTokens: 200, outputTokens: 100 }, model: 'fake' },
      { kind: 'turn_steered', turnId, text },
      { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
    ]);
  }
  return log.readNewest(id, 1)[0].seq;
}

function verify(events, stdout) {
  assert.equal(events[0].text, prompt);
  const toolCalls = events.filter(({ kind }) => kind === 'tool_call');
  const results = events.filter(({ kind }) => kind === 'tool_result');
  assert.equal(toolCalls.length, calls);
  assert.deepEqual(results.map(({ callId, status, output }) => [callId, status, output]), toolCalls.map(({ callId }) => [callId, 'ok', listing]));
  assert.equal(events.at(-1).kind, 'turn_ended');
  assert.equal(events.at(-1).status, 'completed');
  assert.equal(stdout, `> ${prompt}\n` + toolCalls.map(({ callId }) => `[call ${callId}] list_files ${JSON.stringify(input)}\n[ok] ${listing}\n`).join('') + `${listing}\n[turn completed]\n`);
}

async function sample(dist, labels) {
  const [{ startDaemon }, { openDatabase }, { EventLog }, { Secrets }, { ApiClient }, { FakeProvider }] =
    await Promise.all(['daemon', 'db', 'events', 'secrets', 'client', 'fake'].map((module) => load(dist, module)));
  const home = mkdtempSync(join(tmpdir(), 'bench-cli-'));
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const log = new EventLog(db, new Secrets({}));
  let daemon;
  let proxy;
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, googleKeepAliveDays: 0 }));
    mkdirSync(join(home, 'workspace', input.path), { recursive: true });
    writeFileSync(join(home, 'workspace', input.path, listing), 'synthetic\n');
    const cursor = history(log);
    let provider;
    if (modelDelayMs > 0) {
      const fake = new FakeProvider();
      provider = { async complete(request, signal) {
        await sleep(modelDelayMs, undefined, { signal });
        return fake.complete(request, signal);
      } };
    }
    daemon = await startDaemon(home, { presets: [], cliFolders: [], keychain: 'encrypted-file', provider });
    if (rttMs > 0) proxy = await relay(daemon.url);
    if (!cold) {
      const api = new ApiClient(daemon.url, daemon.token);
      const warm = await api.call('POST', '/v1/sessions', { title: 'Warm-up' });
      await api.call('POST', `/v1/sessions/${warm.id}/messages`, { text: 'hello' });
      for await (const event of api.events(warm.id, warm.lastSeq)) {
        if (event.kind === 'turn_ended') {
          assert.equal(event.status, 'completed');
          break;
        }
      }
    }
    const cliHome = mkdtempSync(join(home, 'cli-'));
    writeFileSync(join(cliHome, 'endpoint.json'), JSON.stringify({ url: proxy?.url ?? daemon.url }));
    writeFileSync(join(cliHome, 'token'), daemon.token, { mode: 0o600 });
    const requests = [];
    const start = performance.now();
    const cpuStart = process.cpuUsage();
    const observe = ({ request, response }) => {
      const path = request.url.split('?')[0];
      const row = { method: request.method, path, ms: performance.now() - start };
      requests.push(row);
      response.once('finish', () => { row.status = response.statusCode; });
    };
    const requestsChannel = channel('http.server.request.start');
    if (trace) requestsChannel.subscribe(observe);
    try {
      const { stdout, stderr } = await run(process.execPath, [resolve(dist, 'cli.js'), 'send', id, prompt], {
        env: { ...process.env, AGENTD_HOME: cliHome }, timeout: 90_000,
      });
      const elapsedMs = performance.now() - start;
      const cpu = process.cpuUsage(cpuStart);
      const events = log.read(id, cursor);
      assert.equal(stderr, '');
      verify(events, stdout);
      console.log(JSON.stringify({ kind: 'sample', ...labels, calls, historyTurns, rttMs, cold, modelDelayMs, elapsedMs, daemonRelayCpuMs: (cpu.user + cpu.system) / 1000, events: events.length, errors: 0, ...(trace && { requests }) }));
    } catch (error) {
      console.log(JSON.stringify({ kind: 'sample', ...labels, calls, historyTurns, rttMs, cold, modelDelayMs, errors: 1, error: String(error) }));
      throw error;
    } finally {
      if (trace) requestsChannel.unsubscribe(observe);
    }
  } finally {
    await proxy?.close();
    await daemon?.stop();
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
}

for (let round = 1; round <= rounds; round++) {
  const order = round % 2 ? [0, 1] : [1, 0];
  for (const side of order) await sample([before, after][side], { side: ['before', 'after'][side], round });
}
