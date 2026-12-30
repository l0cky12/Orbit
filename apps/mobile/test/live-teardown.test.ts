import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { teardown } from './live/teardown';

test('a missing entry point leaves only the setup error and no temporary home', async () => {
  const home = mkdtempSync(join(tmpdir(), 'phone-no-entry-'));
  const setupError = new Error('Build the daemon first');
  const run = async () => {
    try {
      if (!existsSync(join(home, 'missing.js'))) throw setupError;
    } finally {
      await teardown(home, createServer());
    }
  };
  await expect(run()).rejects.toBe(setupError);
  expect(existsSync(home)).toBe(false);
});

test('a child that already exited by signal needs no second exit event', async () => {
  const home = mkdtempSync(join(tmpdir(), 'phone-signalled-'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  expect(child.exitCode).toBeNull();
  expect(child.signalCode).toBe('SIGKILL');
  await teardown(home, createServer(), child);
  expect(existsSync(home)).toBe(false);
});
