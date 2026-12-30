import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { windowsFiles } from '../src/windows-storage.js';

const children = vi.hoisted((): ChildProcess[] => []);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const replies = [
    `process.stdout.write('{"entries":['); process.stdin.destroy();`,
    `console.log('{"entries":"invalid","regular":false,"size":0,"modifiedAt":0}');`,
    `console.log('{"entries":[{"name":"ok","kind":"file"}],"regular":false,"size":0,"modifiedAt":0}'); process.stdin.destroy();`,
  ];
  return {
    ...actual,
    spawn() {
      const script = `process.stdin.once('data', () => { ${replies.shift()} });`;
      const child = actual.spawn(process.execPath, ['-e', script], { windowsHide: true });
      children.push(child);
      return child;
    },
  };
});

it('rejects every waiting file operation on a broken reply and replaces the helper', async () => {
  const list = () => windowsFiles('.', { op: 'names', path: '.', limit: 5 });
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const results = await Promise.allSettled([list(), list()]);
      const failure = { status: 'rejected', reason: new Error('invalid reply from the Windows file helper') };
      expect(results).toEqual([failure, failure]);
      expect(children).toHaveLength(attempt);
    }
    expect(children[1]?.killed).toBe(true);
    expect((await list()).entries).toEqual([{ name: 'ok', kind: 'file' }]);
    expect(children).toHaveLength(3);
  } finally {
    for (const child of children) child.kill();
  }
}, 10_000);
