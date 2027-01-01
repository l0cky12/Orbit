import { mkdtempSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { runProcess } from '../src/process.js';

it.runIf(process.platform === 'win32')('stops a Windows child when its deadline expires', async () => {
  const result = await runProcess({
    file: process.execPath,
    args: ['-e', 'process.stdout.write("started"); setTimeout(() => process.stdout.write("expired"), 6000)'],
    cwd: tmpdir(),
    env: {},
    timeoutMs: 3000,
    captureBytes: 128,
    signal: new AbortController().signal,
    inputFd: 0,
    feed: (input) => void input.end(),
  });
  expect(result.outcome.kind).toBe('timed_out');
  expect(result.stdout.bytes.toString()).toBe('started');
});

async function checkCancelledLauncher(file: string, args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'Skydocked CLI '));
  const script = join(cwd, 'worker.cjs');
  const controller = new AbortController();
  try {
    // Removing the fixture also stops a worker that escaped the launcher's job.
    writeFileSync(script, `
      const { existsSync } = require('node:fs');
      setInterval(() => { if (!existsSync(__filename)) process.exit(); }, 100);
      setTimeout(() => process.exit(), 60_000);
      console.log(process.pid);
    `);
    const result = await runProcess({
      file,
      args,
      cwd,
      env: { PATH: dirname(process.execPath) },
      timeoutMs: 20_000,
      captureBytes: 128,
      signal: controller.signal,
      inputFd: 0,
      feed: (input) => void input.end(),
      onOutput: () => controller.abort(),
    });
    expect(result.outcome).toEqual({ kind: 'killed', signal: 'SIGKILL' });
    const pid = Number(result.stdout.bytes.toString().trim());
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
    unlinkSync(script);
    rmdirSync(cwd);
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 10 });
    throw error;
  }
}

it.runIf(process.platform === 'win32')('stops the worker of a cancelled CLI launcher', async () => {
  const launcher = "require('node:child_process').spawn(process.execPath, ['worker.cjs'], { stdio: 'inherit', windowsHide: true })";
  await checkCancelledLauncher(process.execPath, ['-e', launcher]);
});

it.runIf(process.platform === 'win32')('releases the working directory of a cancelled native launcher', async () => {
  await checkCancelledLauncher(process.env.ComSpec!, ['/d', '/c', 'node.exe worker.cjs']);
});
