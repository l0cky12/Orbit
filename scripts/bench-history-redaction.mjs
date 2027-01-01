// Build both checkouts first. Use Node 24, an empty home, and an idle CPU.
// taskset -c 5 env -i PATH="$PATH" HOME=/tmp/empty-home NODE_ENV=production node scripts/bench-history-redaction.mjs /baseline/dist /candidate/dist 5 key
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const [, , baseline, candidate, samples = '5', fixture = 'token'] = process.argv;
assert(baseline && candidate && Number.isInteger(Number(samples)) && Number(samples) > 0);
assert(['token', 'key', 'many'].includes(fixture));
const run = promisify(execFile);
const id = 'synthetic-history';
const prompt = Array.from({ length: 12 }, () => 'call list_files {"path":"."}').join('\n');
const body = 'skydocked-fixture-' + '0123456789abcdef'.repeat(46);
const file = 'network-fixture.txt';
const token = '0123bcdef4567890'.repeat(4);
const values = fixture === 'token' ? {} : { ANTHROPIC_API_KEY: 'sk-ant-fixture-only-0123456789abcdef'.repeat(2) };
if (fixture === 'many') {
  for (let i = 0; i < 64; i++) values['EXTRA_' + i] = 'x' + (i + 50).toString(36) + '-fixture-unused/"🦔';
}

async function loadBuild(dir) {
  const modules = ['client', 'daemon', 'db', 'events', 'secrets'];
  return Object.assign({}, ...await Promise.all(modules.map((name) => import(pathToFileURL(join(dir, name + '.js')).href))));
}

function history(count) {
  return Array.from({ length: count / 4 }, (_, i) => {
    const turnId = 'old-' + i;
    return [
      { kind: 'turn_started', turnId, text: turnId + ' ' + body, context: '' },
      { kind: 'assistant_message', turnId, content: [{ type: 'text', text: body }], stopReason: 'end_turn', usage: { contextTokens: 200, outputTokens: 100 }, model: 'fake' },
      { kind: 'turn_steered', turnId, text: turnId + ' finished' },
      { kind: 'turn_ended', turnId, status: 'completed', reason: 'end_turn' },
    ];
  }).flat();
}

async function measure(dir, count) {
  const { ApiClient, startDaemon, openDatabase, EventLog, Secrets } = await loadBuild(dir);
  const home = mkdtempSync(join(tmpdir(), 'skydocked-history-'));
  const db = openDatabase(join(home, 'agentd.sqlite'));
  let daemon;
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, googleKeepAliveDays: 0 }));
    writeFileSync(join(home, 'token'), token, { mode: 0o600 });
    writeFileSync(join(home, 'secrets.json'), JSON.stringify(values), { mode: 0o600 });
    const log = new EventLog(db, new Secrets({}));
    log.append(id, [{ kind: 'session_created', title: 'Synthetic chat', origin: { kind: 'chat' } }, ...history(count)]);
    const cursor = log.read(id).at(-1).seq;
    daemon = await startDaemon(home, { presets: [], cliFolders: [], keychain: 'encrypted-file' });
    writeFileSync(join(daemon.config.workspace, file), 'synthetic\n');
    const client = new ApiClient(daemon.url, daemon.token);
    assert.equal((await client.call('GET', '/v1/sessions/' + id)).lastSeq, cursor);

    const startCpu = process.cpuUsage();
    const started = performance.now();
    const { stdout, stderr } = await run(process.execPath, [join(dir, 'cli.js'), 'send', id, prompt], {
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, AGENTD_HOME: home, NODE_ENV: 'production' },
      timeout: 45000,
    });
    const elapsedMs = performance.now() - started;
    const { user, system } = process.cpuUsage(startCpu);

    const events = log.read(id, cursor);
    const calls = events.filter((event) => event.kind === 'tool_call');
    const results = events.filter((event) => event.kind === 'tool_result');
    assert.equal(stderr, '');
    assert.equal(calls.length, 12);
    assert(calls.every((event) => event.tool === 'list_files'));
    assert.deepEqual(results.map((event) => event.callId), calls.map((event) => event.callId));
    assert(results.every((event) => event.status === 'ok' && event.output === file));
    assert.equal(events[0].text, prompt);
    assert.equal(events.at(-1).status, 'completed');
    assert.deepEqual(events.filter((event) => event.kind === 'assistant_message').at(-1).content, [{ type: 'text', text: file }]);
    const expectedStdout = ['> ' + prompt, ...calls.flatMap(({ callId }) => [
      '[call ' + callId + '] list_files {"path":"."}', '[ok] ' + file,
    ]), file, '[turn completed]', ''].join('\n');
    assert.equal(stdout, expectedStdout);
    const output = { kinds: events.map((event) => event.kind), lastSeq: events.at(-1).seq, toolCalls: calls.length };
    return { elapsedMs, processCpuMs: (user + system) / 1000, output };
  } finally {
    await daemon?.stop();
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const outputs = new Map();
for (let round = 1; round <= Number(samples); round++) {
  const builds = [['baseline', resolve(baseline)], ['candidate', resolve(candidate)]];
  const counts = round % 2 ? [20, 1000] : [1000, 20];
  if (round % 2 === 0) builds.reverse();
  for (const count of counts) {
    for (const [build, dir] of builds) {
      const labels = { build, dir, round, count, fixture, action: 'warm-cli-tool-burst' };
      try {
        const result = await measure(dir, count);
        if (outputs.has(count)) assert.deepEqual(result.output, outputs.get(count));
        else outputs.set(count, result.output);
        console.log(JSON.stringify({ ...labels, ...result, errors: 0 }));
      } catch (error) {
        console.log(JSON.stringify({ ...labels, errors: 1 }));
        throw error;
      }
    }
  }
}
