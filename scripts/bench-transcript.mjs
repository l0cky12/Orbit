// node scripts/bench-transcript.mjs artifacts/before dist 5000 2 7
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [before, after, count, size, repeats] = process.argv.slice(2);
const turns = Number(count);
const limit = Number(size);
const n = Number(repeats);
assert.ok([20, 5000].includes(turns) && [2, 30].includes(limit) && Number.isInteger(n) && n > 0);
const homes = [];

async function fixture(dir) {
  const load = (name) => import(pathToFileURL(resolve(dir, name + '.js')).href);
  const { startDaemon } = await load('daemon');
  const { openDatabase } = await load('db');
  const { ApiClient } = await load('client');
  const { Orchestrator } = await load('multi-agent/orchestrator');
  const home = mkdtempSync(join(tmpdir(), 'bench-transcript-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
  const daemon = await startDaemon(home);
  const db = openDatabase(join(home, 'agentd.sqlite'));
  homes.push(async () => {
    db.close();
    await daemon.stop();
    rmSync(home, { recursive: true });
  });
  const api = ApiClient.fromHome(home);
  const insert = db.prepare('INSERT INTO events(session_id,kind,body,created_at) VALUES (?,?,?,?)');
  const add = (body) => insert.run('target', body.kind, JSON.stringify(body), '2026-12-20T12:00:00.000Z');
  const agent = db.prepare('INSERT INTO agents (id, name, instructions, selection, session_id, position) VALUES (?,?,?,NULL,?,?)');
  agent.run('a0', 'Reader', 'test', 'reader', 0);
  agent.run('a1', 'Name 1', 'test', 'target', 1);
  db.transaction(() => {
    add({ kind: 'session_created', title: 'teammate', origin: { kind: 'chat' } });
    add({ kind: 'segment_started', system: 'test', tools: [], summary: null });
    for (let i = 0; i < turns; i++) {
      const turnId = 't' + i;
      add({ kind: 'turn_started', turnId, text: 'Please review this report ' + i, context: 'ok' });
      add({ kind: 'assistant_message', turnId, content: [{ type: 'text', text: 'The summary of this report has been edited. '.repeat(15) + i }],
        usage: { contextTokens: 200, outputTokens: 120 }, model: 'fake', stopReason: 'end_turn' });
      add({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
    }
  })();

  const read = Orchestrator.prototype.readTranscript;
  let elapsed, reply;
  Orchestrator.prototype.readTranscript = function (...args) {
    const start = performance.now();
    reply = read.apply(this, args);
    elapsed = performance.now() - start;
    return reply;
  };
  return async (i) => {
    const { id } = await api.call('POST', '/v1/sessions', { title: 'reader' });
    db.prepare("UPDATE agents SET session_id=? WHERE id='a0'").run(id);
    const path = '/v1/sessions/' + id;
    reply = '';
    const text = 'call read_transcript ' + JSON.stringify(limit === 30 ? { agent: 'a1' } : { agent: 'a1', limit });
    const start = performance.now();
    await api.call('POST', path + '/messages', { turnId: 'read' + i, text });
    let view;
    do {
      view = await api.call('GET', path);
    } while (view.status === 'running' && performance.now() - start < 10000);
    const total = performance.now() - start;
    assert.equal(view.lastTurn?.status, 'completed');
    assert.equal(reply.split('\n').length, limit + 1);
    assert.ok(reply.includes('Please review this report ' + (turns - 1)));
    return { total, read: elapsed, reply };
  };
}

try {
  const a = await fixture(before);
  const b = await fixture(after);
  const samples = [];
  for (let i = 0; i <= n; i++) {
    const [old, current] = i % 2 ? [await a(i), await b(i)] : [await b(i), await a(i)].reverse();
    assert.equal(old.reply, current.reply);
    if (i) samples.push({ old, current });
  }
  for (const key of ['total', 'read']) {
    for (const side of ['old', 'current']) {
      const times = samples.map((pair) => pair[side][key]).sort((a, b) => a - b);
      console.log({ turns, limit, n, key, side, ms: times.map((v) => +v.toFixed(2)) });
    }
  }
} finally {
  for (const cleanup of homes) await cleanup();
}
