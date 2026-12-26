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
