import { randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isInside } from './config.js';
import { errorMessage } from './logger.js';

const URL_WITH_HOST = /\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi;
const PATH_BREAKS = [/[\s=:,;'"`()<>|&]+/, /['"`]/, /[=:,;]/];
const DIRECTORY = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code;

function exists(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    if (hasCode(error, 'ENAMETOOLONG')) return false;
    throw error;
  }
}

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  resolve(path: string, from = this.root): string {
    const wanted = resolve(from, path);
    let existing = wanted;
    while (!exists(existing)) existing = dirname(existing);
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
    const text = argument.replace(URL_WITH_HOST, ' ');
    const pieces = PATH_BREAKS.flatMap((separator) => text.split(separator)).map((piece) => piece.trim());
    for (const piece of new Set([...pieces, argument])) {
      if (piece === '' || piece === '/dev/null') continue;
      if (piece.startsWith('~')) throw new Error(`${piece} is outside the workspace`);
      const parts = piece.split('/');
      if (parts[0] === '' || parts.includes('..') || exists(join(cwd, parts[0] ?? ''))) this.resolve(piece, cwd);
    }
  }

  async read(path: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    return this.#inParent(path, false, async (target) => {
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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
    });
  }

  async list(path: string): Promise<string[]> {
    return this.#inDirectory(this.resolve(path), false, async (at) => {
      const entries = await readdir(at('.'), { withFileTypes: true });
      return entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort();
    });
  }

  async write(path: string, content: string): Promise<void> {
    await this.#inParent(path, true, async (target, at, directory) => {
      const current = await lstat(target).catch(() => null);
      if (current && !current.isFile()) throw new Error(`${path} is not a regular file`);
      const temporary = at(`.agentd-${randomUUID()}.tmp`);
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
      await directory.sync();
    });
  }

  async #inParent<T>(path: string, create: boolean, work: (target: string, at: (name: string) => string, directory: FileHandle) => Promise<T>): Promise<T> {
    const target = this.resolve(path);
    if (target === this.root) throw new Error(`${path} is not a regular file`);
    return this.#inDirectory(dirname(target), create, (at, directory) => work(at(basename(target)), at, directory));
  }

  async #inDirectory<T>(target: string, create: boolean, work: (at: (name: string) => string, directory: FileHandle) => Promise<T>): Promise<T> {
    let path = this.root;
    let directory = await open(path, DIRECTORY);
    const opened = () => (process.platform === 'linux' ? `/proc/self/fd/${directory.fd}` : path);
    const at = (name: string) => `${opened()}/${name}`;
    try {
      for (const name of relative(path, target).split('/').filter(Boolean)) {
        if (create) {
          await mkdir(at(name)).catch((error: unknown) => {
            if (!hasCode(error, 'EEXIST')) throw error;
          });
        }
        const next = await open(at(name), DIRECTORY);
        await directory.close();
        directory = next;
        path = join(path, name);
      }
      return await work(at, directory);
    } catch (error) {
      throw new Error(errorMessage(error).replaceAll(opened(), path), { cause: error });
    } finally {
      await directory.close();
    }
  }
}
