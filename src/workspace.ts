import { randomUUID } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { isInside } from './config.js';

const URL_WITH_HOST = /\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi;
const TOKEN_BREAK = /[\s=:,;'"`()<>|&]+/;

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  resolve(path: string, from = this.root): string {
    const wanted = resolve(from, path);
    let existing = wanted;
    while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
    let canonical: string;
    try {
      canonical = join(realpathSync(existing), relative(existing, wanted));
    } catch {
      throw new Error(`${path} goes through a broken symbolic link`);
    }
    if (!isInside(this.root, canonical)) throw new Error(`${path} is outside the workspace`);
    return canonical;
  }

  checkArgument(argument: string, cwd: string): void {
    for (const token of argument.replace(URL_WITH_HOST, ' ').split(TOKEN_BREAK)) {
      if (token === '' || token === '/dev/null') continue;
      if (token.startsWith('~')) throw new Error(`${token} is outside the workspace`);
      if (token.startsWith('/') || token.split('/').includes('..') || existsSync(resolve(cwd, token))) this.resolve(token, cwd);
    }
  }

  async read(path: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    const file = await open(this.resolve(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new Error(`${path} is not a regular file`);
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return { bytes: buffer.subarray(0, Math.min(length, limit)), truncated: length > limit };
    } finally {
      await file.close();
    }
  }

  async list(path: string): Promise<string[]> {
    const entries = await readdir(this.resolve(path), { withFileTypes: true });
    return entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort();
  }

  async write(path: string, content: string): Promise<void> {
    await mkdir(dirname(this.resolve(path)), { recursive: true });
    const target = this.resolve(path);
    if (target === this.root) throw new Error('the workspace itself is not a file');
    const current = await stat(target).catch(() => null);
    if (current && !current.isFile()) throw new Error(`${path} is not a regular file`);
    const temporary = join(dirname(target), `.agentd-${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, 'wx', current ? current.mode & 0o777 : 0o644);
      try {
        await file.writeFile(content);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    const directory = await open(dirname(target), 'r');
    await directory.sync().finally(() => directory.close());
  }
}
