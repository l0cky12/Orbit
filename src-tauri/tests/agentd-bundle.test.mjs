// Checks the agentd that comes with the Windows app: node --test src-tauri/tests/agentd-bundle.test.mjs
// Build the app first, or name a folder and a node program in BUNDLE and BUNDLE_NODE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { BUNDLE: bundle = 'artifacts/bundle/agentd', BUNDLE_NODE: node = 'artifacts/bundle/node.exe' } = process.env;
const files = () => readdirSync(bundle, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map(({ parentPath, name }) => join(parentPath, name))
  .map((path) => `${path} ${statSync(path).size} ${statSync(path).mtimeMs}`);

test('agentd is a few files, which Windows has to check one by one', () => {
  assert(files().length < 100, `${files().length} files`);
});

test('agentd starts from code that is already compiled, and leaves its own folder as it is', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'agentd-bundle-'));
  const home = join(folder, 'agentd');
  mkdirSync(home);
  writeFileSync(join(home, 'config.json'), '{"port":0,"provider":{"kind":"fake"}}');
  const before = files();
  const child = spawn(node, [join(bundle, 'dist/main.js')], { env: { ...process.env, AGENTD_HOME: home, SKYDOCKED_AGENTD_PARENT: '1', NODE_DEBUG_NATIVE: 'COMPILE_CACHE' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = once(child, 'exit');
  try {
    let log = '';
    let isStarted = () => {};
    const started = new Promise((resolve) => { isStarted = resolve; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => {
      log += part;
      if (log.includes('daemon started')) isStarted();
    });
    await Promise.race([started, ended.then(() => { throw new Error(log); })]);
    const { url } = JSON.parse(readFileSync(join(home, 'endpoint.json'), 'utf8'));
    const authorization = `Bearer ${readFileSync(join(home, 'token'), 'utf8').trim()}`;
    const call = (path, body) => fetch(`${url}${path}`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const answer = await call('/v1/sessions', {});
    assert(answer.ok, `${answer.status}`);
    const { id } = await answer.json();
    assert((await call(`/v1/sessions/${id}/messages`, { text: 'hello' })).ok);
    assert.match(log, /main\.js was accepted|chunk-\w+\.js was accepted/);
    // The app ends agentd in this way too. Node adds what it had to compile as it ends.
    child.stdin.end();
    await ended;
  } finally {
    child.kill();
    await ended;
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  assert.deepEqual(files(), before);
});
