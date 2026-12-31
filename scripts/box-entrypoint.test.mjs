import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entrypoint = fileURLToPath(new URL('../docker/orbit-box-debian13/entrypoint.sh', import.meta.url));

test('managed box restarts recover empty settings and preserve existing settings', { skip: process.platform !== 'linux' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'box-start-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, 'config.json');
  // Exit both services immediately so the real entrypoint requests a restart.
  writeFileSync(join(home, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const env = { PATH: home + ':/usr/bin:/bin', AGENTD_HOME: home, ORBIT_HOME_ACCOUNT_ID: 'test', ORBIT_BOX_TOKEN: 'dummy', ORBIT_BOX_PORT: '7718' };
  for (const saved of [undefined, '', '{"workspace":"/custom"}', '{"unfinished":']) {
    if (saved !== undefined) writeFileSync(config, saved);
    for (let attempt = 0; attempt < 2; attempt++) {
      // The entrypoint calls sync, which can take seconds on a runner that is still writing node_modules to disk.
      const run = spawnSync('bash', [entrypoint], { env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, /a service stopped/);
      const actual = readFileSync(config, 'utf8');
      if (saved) assert.equal(actual, saved);
      else assert.deepEqual(JSON.parse(actual), { workspace: '/workspace' });
    }
  }
});
