import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Workspace } from '../src/workspace.js';

let root: string;
let workspace: Workspace;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'workspace-read-'));
  workspace = new Workspace(root);
});

afterEach(async () => {
  await rm(root, { recursive: true });
});

it.each([
  ['', 4, '', false],
  ['1234', 4, '1234', false],
  ['12345', 4, '1234', true],
  ['1', 0, '', true],
])('reads %j within a limit of %i bytes', async (content, limit, expected, truncated) => {
  await writeFile(join(root, 'data'), content);
  expect(await workspace.read('data', limit)).toEqual({ bytes: Buffer.from(expected), truncated });
});

it.each([
  ['', '1234', '1234', false],
  ['12', '123456', '1234', true],
  ['1234', '1', '1', false],
])('reads the file when it changes after stat from %j to %j', async (before, after, expected, truncated) => {
  const path = join(root, 'data');
  await writeFile(path, before);
  const open = workspace.open.bind(workspace);
  vi.spyOn(workspace, 'open').mockImplementation(async (pathToOpen) => {
    const opened = await open(pathToOpen);
    await writeFile(path, after);
    const { file } = opened;
    const read = file.read.bind(file);
    // Force short, nonzero reads on the same handle.
    vi.spyOn(file, 'read').mockImplementation((...args: unknown[]) => {
      const [buffer, offset, length] = args as [Buffer, number, number];
      return read(buffer, offset, Math.min(length, 2));
    });
    return opened;
  });
  expect(await workspace.read('data', 4)).toEqual({ bytes: Buffer.from(expected), truncated });
});
