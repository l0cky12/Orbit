// Scores the router against labeled messages.
//   npm run eval:chat-routing -- [development|holdout] [--model=claude-haiku-5-5] [--repeat=3] [--cases=file.json]
// Without --model, a message that needs a model counts as a new request, which is also what a failed call does.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FIND_TOPIC, routeChat, topicQuestion } from '../../dist/chat-routing.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: 'string' }, repeat: { type: 'string', default: '1' }, cases: { type: 'string' } } });
const split = positionals[0] ?? 'development';
if (!['development', 'holdout'].includes(split)) throw new Error('Choose development or holdout.');
const { worlds, cases } = JSON.parse(readFileSync(values.cases ?? new URL('cases.json', import.meta.url), 'utf8'));
const selected = cases.filter((row) => !!row.holdout === (split === 'holdout'));
const now = Date.now();
const empty = mkdtempSync(join(tmpdir(), 'chat-routing-'));

const topicsOf = (world) => worlds[world].toSorted((a, b) => a.ago - b.ago).map(({ topic, ago, request, answer = '', active }, i) => ({
  session: topic, turnId: topic + i, request, answer, active: !!active, asks: /\?\s*$/.test(answer), at: now - ago * 60_000,
}));

async function askModel(input) {
  const args = ['-p', '--tools', '', '--disable-slash-commands', '--strict-mcp-config', '--no-session-persistence', '--model', values.model, '--effort', 'low', '--output-format', 'json', '--system-prompt', FIND_TOPIC];
  const start = performance.now();
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: empty, timeout: 60_000, env: { ...process.env, CLAUDE_CODE_MAX_RETRIES: '0' }, stdio: ['pipe', 'pipe', 'ignore'] });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.on('error', reject);
    child.on('close', () => resolve(text));
    child.stdin.end(input);
  });
  const reply = JSON.parse(stdout);
  if (reply.is_error || !Object.hasOwn(reply.modelUsage, values.model)) throw new Error('No verified reply from ' + values.model);
  return { text: reply.result, cost: reply.total_cost_usd, ms: performance.now() - start };
}

async function outcome(row, calls) {
  const route = routeChat(row.message, { getTopics: () => topicsOf(row.world), explicit: undefined, question: undefined, now });
  if (route.kind === 'new') return 'new';
  if (route.kind === 'continue') return route.target.session;
  if (route.kind === 'stop') return 'stop:' + route.target.session;
  if (route.kind === 'notice') return route.clarify ? 'ask' : 'none';
  const { input, read } = topicQuestion(route, now);
  if (!values.model) return calls.push({}), 'new';
  const reply = await askModel(input).catch((error) => ({ error: error.message }));
  calls.push(reply);
  return reply.error ? 'new' : read(reply.text)?.session ?? 'new';
}

function verdict({ expect, ok = [] }, got) {
  if (got === expect) return got === 'ask' ? 'correct question' : 'right';
  if (ok.includes(got)) return 'harmless';
  if (got === 'ask') return 'needless question';
  if (got === 'new' || got === 'none') return expect === 'ask' ? 'question left out' : 'missed follow-up';
  return got.startsWith('stop:') ? 'WRONG STOP' : 'WRONG CONTINUE';
}

const middle = (list, at) => Math.round(list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * at))]);
try {
  for (let run = 1; run <= Number(values.repeat); run++) {
    const calls = [];
    const results = [];
    const queue = selected.entries();
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (const [i, row] of queue) results[i] = await outcome(row, calls);
    }));
    const counts = {};
    selected.forEach((row, i) => {
      const found = verdict(row, results[i]);
      counts[found] = (counts[found] ?? 0) + 1;
      if (run === 1 && !['right', 'harmless', 'correct question'].includes(found)) console.log(`${found}: ${row.id} [${row.world}] ${JSON.stringify(row.message.slice(0, 90))} wanted ${row.expect}, got ${results[i]}`);
    });
    const answered = calls.filter(({ ms }) => ms);
    console.log(JSON.stringify({ split, run, messages: selected.length, ...counts, modelCalls: calls.length, failedCalls: calls.filter(({ error }) => error).length,
      ...(answered.length && { medianMs: middle(answered.map(({ ms }) => ms), 0.5), p90Ms: middle(answered.map(({ ms }) => ms), 0.9), dollars: Number(answered.reduce((sum, { cost }) => sum + cost, 0).toFixed(5)) }) }));
  }
} finally {
  rmSync(empty, { recursive: true, force: true });
}
