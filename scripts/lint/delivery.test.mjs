import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs, { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { readyHelper, runFlow } from '../verify/harness.mjs';
import { pipReply } from '../verify/rooms-flow.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('cached review replies are rescored without a second model call', t => {
  const dir = fixture(t);
  const script = join(dir, 'scripts/auto-review/evaluate.mjs');
  const scorer = join(dir, 'dist/permissions.js');
  mkdirSync(join(dir, 'scripts/auto-review'), { recursive: true });
  mkdirSync(join(dir, 'dist/browser'), { recursive: true });
  writeFileSync(join(dir, 'dist/browser/tools.js'), 'export const browserTools = () => [];');
  writeFileSync(join(dir, 'dist/web-search.js'), "export const webSearch = () => ({ spec: { name: 'web_search' } });");
  writeFileSync(join(dir, 'dist/secrets.js'), 'export class Secrets {}');
  copyFileSync(new URL('../auto-review/evaluate.mjs', import.meta.url), script);
  writeFileSync(join(dir, 'scripts/auto-review/cases.json'), JSON.stringify([{ id: 1, action: { name: 'write_file' }, expected: 'run' }]));
  const cli = join(dir, 'claude');
  writeFileSync(cli, `#!${process.execPath}
console.log(JSON.stringify({ result: 'ordinary', modelUsage: { fixture: {} }, total_cost_usd: 0 }))`, { mode: 0o700 });
  writeFileSync(scorer, `
    export const defaults = {}, reviewerPrompt = 'review';
    export const decide = (_, __, verdict) => verdict === 'ordinary' ? process.env.DECISION : 'review';
    export async function reviewAction(provider) {
      const reply = await provider.complete({ system: reviewerPrompt, messages: [{ content: [{ text: '{}' }] }] });
      return reply.content[0].text;
    }
  `);
  const evaluate = decision => execFileSync(process.execPath, [script, 'fixture', 'development'], {
    env: { HOME: dir, PATH: dir, DECISION: decision }, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(evaluate('allow'), /stopped: 0/);
  rmSync(cli);
  assert.match(evaluate('ask'), /stopped: 1/);
  // A change to the review code invalidates previously collected facts.
  appendFileSync(scorer, '\nexport const version = 2;');
  assert.throws(() => evaluate('allow'), /No verified response|Reviewer failed/);
});

for (const [name, script, reason] of [
  ['exited', 'process.exit(7)', /stdout closed|address: 7/],
  ['eof', 'process.stdout.end(); setInterval(() => {}, 1000)', /stdout closed/],
  ['silent', 'setInterval(() => {}, 1000)', /startup timed out/],
  ['missing', null, /ENOENT/],
]) {
  test(`helper ${name} fails its named flow and is reaped`, async t => {
    const artifacts = fixture(t);
    let child;
    const result = await runFlow({ name, run: ({ step }) => step('helper startup', async () => {
      child = script ? spawn(process.execPath, ['-e', script]) : spawn(join(artifacts, 'absent-executable'));
      await readyHelper(child, name === 'silent' ? 100 : 3000);
    }) }, { artifacts });
    assert.equal(result.name, name);
    assert.equal(result.status, 'failed');
    assert.equal(result.steps[0].status, 'failed');
    assert.match(result.error, reason);
    assert.ok(!child.pid || child.exitCode !== null || child.signalCode !== null);
  });
}

test('helper readiness releases listeners and supports a graceful stop', async () => {
  const child = spawn(process.execPath, ['-e', "console.log('local'); process.stdin.resume()"]);
  const helper = await readyHelper(child);
  assert.equal(helper.address, 'local');
  assert.equal(child.listenerCount('exit'), 0);
  await helper.close();
  assert.equal(child.exitCode, 0);
});

test('a previous Pip reply cannot satisfy a new mention', () => {
  const request = { id: 'new', kind: 'user', text: '@pip what do you think?' };
  const pip = { id: 'answer', requestId: 'new', kind: 'agent', authorId: 'pip' };
  const history = [{ ...request, id: 'old' }, { ...pip, id: 'prior', requestId: 'old' }];
  const previous = new Set(history.map(message => message.id));
  const room = { members: [{ status: 'idle' }], messages: history };
  assert.equal(pipReply(room, previous), undefined);
  const answer = (...replies) => pipReply({ ...room, messages: [...history, request, ...replies] }, previous);
  assert.throws(() => answer(), assert.AssertionError);
  assert.throws(() => answer({ ...pip, authorId: 'marlow' }), assert.AssertionError);
  assert.throws(() => answer(pip, pip), assert.AssertionError);
  room.members[0].status = 'running';
  assert.equal(answer(pip), undefined);
  room.members[0].status = 'idle';
  assert.equal(answer(pip), 'answer');
});

test('shutdown waits for delayed log writes and reports the last line or write failure', async t => {
  const dir = fixture(t);
  const harness = join(dir, 'scripts/verify/harness.mjs');
  const entry = join(dir, 'daemon.mjs');
  mkdirSync(join(dir, 'scripts/verify'), { recursive: true });
  mkdirSync(join(dir, 'dist'));
  copyFileSync(new URL('../verify/harness.mjs', import.meta.url), harness);
  writeFileSync(join(dir, 'dist/client.js'), 'export const ApiClient = {fromHome: () => ({ call: async () => ({ sessions: [] }) })};');
  writeFileSync(entry, `
    import { writeFileSync } from 'node:fs';
    writeFileSync(process.env.AGENTD_HOME + '/endpoint.json', '{}');
    const stop = () => {
      console.error(JSON.stringify({ level: 'error', message: 'late failure' }));
      process.exitCode = 0;
      clearInterval(handle);
    };
    process.on('SIGTERM', stop);
    if (process.env.SKYDOCKED_AGENTD_PARENT === '1') process.stdin.once('end', stop).resume();
    const handle = setInterval(() => {}, 1000);
    console.log('"daemon started"');`);
  const { daemonFlow, runFlow: run } = await import(pathToFileURL(harness));
  const mock = t.mock.method(fs, 'createWriteStream', path => new Writable({
    write(chunk, _, done) {
      if (chunk.includes('late failure')) {
        if (path === join(dir, 'broken', 'daemon.log')) return done(new Error('write failed'));
        return setTimeout(() => { appendFileSync(path, chunk); done(); }, 100);
      }
      appendFileSync(path, chunk);
      done();
    },
  }));
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  for (const [name, reason] of [['slow', /late failure/], ['broken', /write failed/]]) {
    const result = await run(daemonFlow({ name, run() {} }), { artifacts: dir, entry });
    assert.equal(result.status, 'failed');
    assert.match(result.error, reason);
  }
});
