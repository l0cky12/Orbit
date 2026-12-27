import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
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

it.runIf(process.platform === 'win32')('stops the worker of a cancelled CLI launcher', async () => {
  const controller = new AbortController();
  const worker = 'console.log(process.pid); setTimeout(() => {}, 12000)';
  const launcher = "require('node:child_process').spawn(process.execPath, ['-e', process.argv[1]], { stdio: 'inherit', windowsHide: true })";
  const result = await runProcess({
    file: process.execPath,
    args: ['-e', launcher, worker],
    cwd: tmpdir(),
    env: {},
    timeoutMs: 20000,
    captureBytes: 128,
    signal: controller.signal,
    inputFd: 0,
    feed: (input) => void input.end(),
    onOutput: () => controller.abort(),
  });
  const pid = Number(result.stdout.bytes.toString().trim());
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
});

it.runIf(process.platform === 'win32')('releases the working directory of a cancelled native launcher', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'Orbit CLI '));
  const script = join(cwd, 'worker.cjs');
  writeFileSync(script, 'console.log(process.pid); setTimeout(() => {}, 12000)');
  const controller = new AbortController();
  try {
    const result = await runProcess({
      file: process.env.ComSpec!,
      args: ['/d', '/c', 'node.exe worker.cjs'],
      cwd,
      env: { PATH: dirname(process.execPath) },
      timeoutMs: 20000,
      captureBytes: 128,
      signal: controller.signal,
      inputFd: 0,
      feed: (input) => void input.end(),
      onOutput: () => controller.abort(),
    });
    const pid = Number(result.stdout.bytes.toString().trim());
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
  } finally {
    unlinkSync(script);
    rmdirSync(cwd);
  }
});
