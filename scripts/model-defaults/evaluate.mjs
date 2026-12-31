// Runs the cases through a real agentd: node scripts/model-defaults/evaluate.mjs <provider> <model> <effort|default> <development|holdout|hard> [repeats]
// Run `npm run build` first. Results are appended to ~/.cache/skydocked-model-trials/results.jsonl, and a finished trial is not paid for twice.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { cases, world } from './cases.mjs';

const [, , provider, model, effort = 'default', split = 'development', repeats = '1'] = process.argv;
if (!provider || !model || !['development', 'holdout', 'hard'].includes(split)) throw new Error('Give a provider, a model, an effort or default, and development, holdout or hard.');
const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(here));
const { ApiClient } = await import('../../dist/client.js');
const LIMIT_USD = Number(process.env.EVAL_LIMIT_USD ?? 20);
const TRIAL_MS = Number(process.env.EVAL_TRIAL_MS ?? 240_000);
const PARALLEL = Number(process.env.EVAL_PARALLEL ?? 5);
const store = join(homedir(), '.cache', 'skydocked-model-trials');
const results = join(store, 'results.jsonl');
mkdirSync(store, { recursive: true });
/** A changed case is tried again. The others keep their results. */
const versionOf = ({ turns, files, check }) => createHash('sha256').update(JSON.stringify([turns, files, check.toString()])).digest('hex').slice(0, 12);
const read = () => (existsSync(results) ? readFileSync(results, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const spent = () => read().reduce((sum, { usd }) => sum + (usd ?? 0), 0);

const PROGRAMS = { 'claude-cli': 'claude', 'codex-cli': 'codex', 'grok-cli': 'grok' };

/** Stands before the real program on the PATH and writes down what each call says it used. */
function recorder(folder, program) {
  const real = execFileSync('sh', ['-c', `command -v ${program}`], { encoding: 'utf8' }).trim();
  mkdirSync(folder);
  const file = join(folder, program);
  writeFileSync(file, `#!${process.execPath}
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const child = spawn(${JSON.stringify(real)}, process.argv.slice(2), { stdio: ['inherit', 'pipe', 'inherit'] });
let output = '';
child.stdout.on('data', (chunk) => { output += chunk; process.stdout.write(chunk); });
child.on('close', (code) => {
  for (const line of output.split('\\n')) {
    try {
      const { type, is_error, total_cost_usd, usage, modelUsage } = JSON.parse(line);
      if (usage && type !== 'assistant') appendFileSync(${JSON.stringify(join(folder, 'calls.jsonl'))}, JSON.stringify({ type, is_error, total_cost_usd, usage, models: Object.keys(modelUsage ?? {}) }) + '\\n');
    } catch {}
  }
  process.exitCode = code ?? 1;
});
`, { mode: 0o700 });
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
}

/** Ends a daemon with everything it started. */
function end(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

const filesIn = (folder) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((each) => each.isFile()).map((each) => {
  const file = join(each.parentPath, each.name);
  return [relative(folder, file), readFileSync(file, 'utf8')];
}));

async function trial(test, repeat) {
  const home = mkdtempSync(join(tmpdir(), 'model-trial-'));
  const workspace = join(home, 'workspace');
  const state = join(home, 'assistant.json');
  mkdirSync(workspace);
  writeFileSync(state, JSON.stringify(world()));
  for (const [name, text] of Object.entries(test.files ?? {})) {
    mkdirSync(dirname(join(workspace, name)), { recursive: true });
    writeFileSync(join(workspace, name), text);
  }
  const tools = ['list_events', 'create_event', 'update_event', 'delete_event', 'list_reminders', 'create_reminder', 'delete_reminder'];
  const chosen = provider === 'ollama' ? { kind: 'ollama', model, ...(process.env.OLLAMA_URL && { baseURL: process.env.OLLAMA_URL }) } : { kind: provider, model };
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    port: 0, workspace, provider: chosen, maxModelCallsPerTurn: 12,
    mcpServers: { assistant: { command: process.execPath, args: [join(here, 'assistant-server.mjs'), state], safeTools: tools } },
  }));
  const programs = join(home, 'recorder');
  if (PROGRAMS[provider]) recorder(programs, PROGRAMS[provider]);
  const env = { PATH: `${programs}${delimiter}${process.env.PATH}`, HOME: home, AGENTD_HOME: home, CLAUDE_CONFIG_DIR: join(homedir(), '.claude'), CODEX_HOME: join(homedir(), '.codex'), GROK_HOME: join(homedir(), '.grok') };
  const daemon = spawn(process.execPath, [join(root, 'dist/main.js')], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [daemon.stdout, daemon.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const started = performance.now();
  try {
    for (let i = 0; !output.includes('"daemon started"'); i++) {
      if (i > 1_800 || daemon.exitCode !== null) throw new Error(`agentd did not start: ${output.slice(-400)}`);
      await sleep(50);
    }
    const client = ApiClient.fromHome(home);
    const permissions = await client.call('GET', '/v1/permissions');
    await client.call('PUT', '/v1/permissions', { ...permissions, mode: 'run' });
    const selection = { provider, model, ...(effort !== 'default' && { effort }) };
    const session = await client.call('POST', '/v1/sessions', { title: test.id, selection });
    const replies = [];
    let failure = null;
    const began = performance.now();
    for (const text of test.turns) {
      const before = (await client.call('GET', `/v1/sessions/${session.id}/events`)).events.length;
      await client.call('POST', `/v1/sessions/${session.id}/messages`, { text });
      for (;;) {
        await sleep(250);
        // A busy computer can answer late. The turn goes on, so ask again.
        const events = (await client.call('GET', `/v1/sessions/${session.id}/events`).catch(() => ({ events: [] }))).events.slice(before);
        const end = events.find(({ kind }) => kind === 'turn_ended');
        if (end) {
          if (end.status !== 'completed') failure = `${end.status}: ${end.reason}`.slice(0, 200);
          replies.push(events.filter(({ kind }) => kind === 'assistant_message').flatMap(({ content }) => content.flatMap((block) => (block.type === 'text' ? [block.text] : []))).join('\n'));
          break;
        }
        if (performance.now() - began > TRIAL_MS) {
          failure = 'took too long';
          break;
        }
      }
      if (failure) break;
    }
    const ms = Math.round(performance.now() - began);
    const calls = existsSync(join(programs, 'calls.jsonl')) ? readFileSync(join(programs, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    const passed = !failure && Boolean(test.check({ state: JSON.parse(readFileSync(state, 'utf8')), files: filesIn(workspace), replies, last: replies.at(-1) ?? '' }));
    const sum = (field) => calls.reduce((total, { usage }) => total + (usage[field] ?? 0), 0);
    return {
      version: versionOf(test), provider, model, effort, split, id: test.id, repeat, passed, failure, ms, startMs: Math.round(began - started), calls: calls.length,
      usd: calls.some(({ total_cost_usd }) => total_cost_usd !== undefined) ? calls.reduce((total, { total_cost_usd }) => total + (total_cost_usd ?? 0), 0) : null,
      input: sum('input_tokens'), cached: sum('cache_read_input_tokens'), written: sum('cache_creation_input_tokens'), output: sum('output_tokens'),
      answeredBy: [...new Set(calls.flatMap(({ models }) => models))], at: new Date().toISOString(), ...(!passed && { last: (replies.at(-1) ?? '').slice(0, 600) }),
    };
  } finally {
    end(daemon.pid, 'SIGTERM');
    await Promise.race([new Promise((resolve) => (daemon.exitCode === null ? daemon.once('exit', resolve) : resolve())), sleep(8_000)]);
    end(daemon.pid, 'SIGKILL');
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const done = new Set(read().map((row) => [row.version, row.provider, row.model, row.effort, row.repeat].join()));
const only = process.env.EVAL_ONLY?.split(',');
const queue = Array.from({ length: Number(repeats) }, (_, repeat) => cases.filter((each) => each.split === split && (!only || only.includes(each.id))).map((test) => [test, repeat])).flat()
  .filter(([test, repeat]) => !done.has([versionOf(test), provider, model, effort, repeat].join()));
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    if (spent() >= LIMIT_USD) throw new Error(`Stopped at the limit of $${LIMIT_USD}.`);
    const row = await trial(...next);
    appendFileSync(results, `${JSON.stringify(row)}\n`);
    console.log(row.passed ? 'pass' : 'FAIL', row.id, `${(row.ms / 1000).toFixed(1)}s`, row.usd === null ? `${row.input}+${row.output} tokens` : `$${row.usd.toFixed(4)}`, row.failure ?? '');
  }
}));
console.log(`Spent so far: $${spent().toFixed(2)}`);
