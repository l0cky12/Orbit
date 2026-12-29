// Node 24 and Claude Code. Default is local replay. --live uses your subscription.
// node scripts/bench-voice-cleanup.mjs BEFORE_DIST AFTER_DIST [--live] [--effort low] [--model ID] [--rounds 3]
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { json } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { positionals: [before, after], values } = parseArgs({
  allowPositionals: true,
  options: { live: { type: 'boolean' }, effort: { type: 'string' }, model: { type: 'string' }, rounds: { type: 'string' } },
});
const { model = 'claude-opus-5-6', effort, live } = values;
const rounds = Number(values.rounds ?? 1);
assert(before && after && resolve(before) !== resolve(after) && Number.isSafeInteger(rounds) && rounds > 0);
const cases = [
  ['meet on monday scratch that tuesday', 'Meet on Tuesday.'],
  ['um can you send the file to Ada', 'Can you send the file to Ada?'],
  ['please send three copies of the report', 'Please send 3 copies of the report.'],
  ['please ask Ada to review the draft before the team meeting tomorrow morning', 'Please ask Ada to review the draft before the team meeting tomorrow morning.'],
];

// Exercise the installed CLI with immediate, scripted replies. This measures overhead only.
function replay(answer) {
  return createServer(async (req, res) => {
    if (!req.url.startsWith('/v1/messages')) return res.writeHead(404).end();
    const body = await json(req);
    const tool = body.tools?.find(({ name }) => name === 'StructuredOutput');
    const content = tool ? { type: 'tool_use', id: 'toolu_1', name: tool.name, input: {} } : { type: 'text', text: '' };
    const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify({ text: answer(), tool_calls: [] }) } : { type: 'text_delta', text: answer() };
    const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: body.model, usage: { input_tokens: 1, output_tokens: 1 } } });
    send('content_block_start', { index: 0, content_block: content });
    send('content_block_delta', { index: 0, delta });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop');
    res.end();
  });
}

const home = mkdtempSync(join(tmpdir(), 'bench-voice-'));
const daemons = [];
let expected;
const server = live ? null : replay(() => expected);

async function setup(dist, name) {
  const load = (file) => import(pathToFileURL(resolve(dist, file)).href);
  const dir = mkdtempSync(join(home, name));
  if (server) {
    const { claudeCli } = await load('claude-cli.js');
    claudeCli.isolate = () => ({
      HOME: dir, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ANTHROPIC_API_KEY: 'local-test-only', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    });
  }
  const { startDaemon } = await load('daemon.js');
  const { ApiClient } = await load('client.js');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, providers: [{ kind: 'claude-cli', model }], googleKeepAliveDays: 0 }));
  const daemon = await startDaemon(dir, { presets: [], keychain: 'encrypted-file' });
  daemons.push(daemon);
  return new ApiClient(daemon.url, daemon.token);
}

async function measure(client, transcript) {
  const body = JSON.stringify({ transcript, words: transcript.includes('Ada') ? ['Ada'] : [], draft: '', cue: 'scratch that', selection: { provider: 'claude-cli', model, effort } });
  const signal = AbortSignal.timeout(60_000);
  const start = performance.now();
  try {
    const response = await client.request('/v1/voice/cleanup', { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal });
    const reply = await json(response);
    const ms = Math.round(performance.now() - start);
    if (response.statusCode !== 200) return { ms, failure: /rate limit/i.test(JSON.stringify(reply)) ? 'rate limited' : response.statusCode };
    return { ms, text: reply.text, exact: reply.text === expected };
  } catch (error) {
    if (!signal.aborted) throw error;
    return { ms: Math.round(performance.now() - start), failure: 'timeout' };
  }
}

async function compare(clients) {
  const times = { before: [], after: [] };
  for (let i = 0; i < rounds * cases.length; i++) {
    const [transcript, target] = cases[i % cases.length];
    expected = target;
    const pair = {};
    for (const name of i % 2 ? ['after', 'before'] : ['before', 'after']) {
      pair[name] = await measure(clients[name], transcript);
      console.log(JSON.stringify({ i, name, transcript, ...pair[name] }));
    }
    if (pair.before.failure || pair.after.failure) {
      console.error('Incomplete pair. Stopping without reporting a cleanup speedup.');
      process.exitCode = 1;
      return;
    }
    for (const name of ['before', 'after']) times[name].push(pair[name].ms);
    if (!pair.before.exact || !pair.after.exact) process.exitCode = 1;
  }
  for (const [name, samples] of Object.entries(times)) {
    const sorted = samples.toSorted((a, b) => a - b);
    const mid = sorted.length / 2;
    console.log(name, { median: (sorted[mid - 1] + sorted[mid]) / 2, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] });
  }
}

try {
  console.log(live ? 'LIVE' : 'LOCAL REPLAY — no model inference', model, effort ?? 'default effort');
  if (server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  await compare({ before: await setup(before, 'before'), after: await setup(after, 'after') });
} finally {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  server?.close();
  rmSync(home, { recursive: true, force: true });
}
