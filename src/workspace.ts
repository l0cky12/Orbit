import { randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync, type Stats } from 'node:fs';
import { lstat, mkdir, open, opendir, readdir, rename, rm, unlink, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isInside } from './config.js';
import { errorMessage } from './logger.js';
import { windowsDirectoryGuard } from './windows-storage.js';

const METADATA_BATCH = 4;
const DIRECTORY = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

export const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code;

const UNREADABLE = ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'];
const isUnreadable = (error: unknown) => UNREADABLE.some((code) => hasCode(error, code));

export type WorkspaceFile = { path: string; size: number; modifiedAt: Date };
export type WalkLimits = { entries: number; depth: number };

/* A file system can hold times that a Date cannot. */
const modifiedAt = ({ mtime }: Stats) => (Number.isNaN(mtime.getTime()) ? new Date(0) : mtime);

async function fileMetadata(target: string, path: string): Promise<WorkspaceFile | null> {
  const stats = await lstat(target).catch(() => null);
  return stats?.isFile() ? { path, size: stats.size, modifiedAt: modifiedAt(stats) } : null;
}

function exists(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    if (hasCode(error, 'ENAMETOOLONG')) return false;
    throw error;
  }
}

export async function readUpTo(file: FileHandle, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const buffer = Buffer.allocUnsafe(limit + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return { bytes: buffer.subarray(0, Math.min(length, limit)), truncated: length > limit };
}

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  resolve(path: string, from = this.root): string {
    const wanted = resolve(from, path);
    let existing = wanted;
    while (!exists(existing)) {
      const parent = dirname(existing);
      if (parent === existing) throw new Error(`${path} is outside the workspace`);
      existing = parent;
    }
    let canonical: string;
    try {
      canonical = join(realpathSync(existing), relative(existing, wanted));
    } catch {
      throw new Error(`${path} goes through a broken symbolic link`);
    }
    if (!isInside(this.root, canonical)) throw new Error(`${path} is outside the workspace`);
    return canonical;
  }

  async open(path: string): Promise<{ file: FileHandle; size: number; modifiedAt: Date }> {
    return this.#inParent(path, false, async (target) => {
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stats = await file.stat();
        if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
        return { file, size: stats.size, modifiedAt: modifiedAt(stats) };
      } catch (error) {
        await file.close();
        throw error;
      }
    });
  }

  async read(path: string, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    const { file } = await this.open(path);
    try {
      return await readUpTo(file, limit);
    } finally {
      await file.close();
    }
  }

  async list(path: string): Promise<string[]> {
    return this.#inDirectory(this.resolve(path), false, async (at) => {
      const entries = await readdir(at('.'), { withFileTypes: true });
      return entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort();
    });
  }

  /* Links are left out. What a link points to is listed under its own path, or is outside the workspace. */
  async files(limits: WalkLimits, isHidden: (name: string) => boolean): Promise<{ files: WorkspaceFile[]; truncated: boolean }> {
    const files: WorkspaceFile[] = [];
    const folders = [''];
    let seen = 0;
    let truncated = false;
    await using guard = process.platform === 'win32' ? await windowsDirectoryGuard() : null;
    for (const folder of folders) {
      if (guard) {
        const paths = [this.root];
        for (const part of folder.split(sep).filter(Boolean)) paths.push(join(paths.at(-1)!, part));
        if (!(await guard.hold(paths))) {
          if (!folder) throw new Error('Windows could not open the workspace');
          continue;
        }
      }
      try {
        await this.#inDirectory(join(this.root, folder), false, async (at) => {
          const pending: Promise<WorkspaceFile | null>[] = [];
          const flush = async () => {
            for (const file of await Promise.all(pending)) {
              if (file) files.push(file);
            }
            pending.length = 0;
          };
          try {
            for await (const entry of await opendir(at('.'))) {
              if (++seen > limits.entries) return;
              if (isHidden(entry.name)) continue;
              const path = join(folder, entry.name);
              if (entry.isDirectory()) {
                if (path.split(sep).length < limits.depth) folders.push(path);
                else truncated = true;
              }
              if (!entry.isFile()) continue;
              pending.push(fileMetadata(at(entry.name), path.split(sep).join('/')));
              if (pending.length === METADATA_BATCH) await flush();
            }
          } finally {
            // The metadata paths can refer to the directory descriptor until the last lstat finishes.
            if (pending.length) await flush();
          }
        });
      } catch (error) {
        const cause = error instanceof Error ? error.cause : null;
        const locked = process.platform === 'win32' && (hasCode(error, 'EBUSY') || hasCode(error, 'EPERM'));
        if (folder === '' || (!isUnreadable(error) && !isUnreadable(cause) && !locked)) throw error;
      }
      if (seen > limits.entries) return { files, truncated: true };
    }
    return { files, truncated };
  }

  async write(path: string, content: string | Uint8Array): Promise<void> {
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
      await directory?.sync();
    });
  }

  async remove(path: string): Promise<void> {
    await this.#inParent(path, false, async (target, at, directory) => {
      const doomed = at(`.agentd-${randomUUID()}.tmp`);
      await rename(target, doomed);
      await directory?.sync();
      await rm(doomed, { recursive: true, force: true });
    });
  }

  async removeFile(path: string): Promise<void> {
    await this.#inParent(path, false, async (target, _at, directory) => {
      if (!(await lstat(target)).isFile()) throw new Error(`${path} is not a regular file`);
      await unlink(target);
      await directory?.sync();
    });
  }

  async #inParent<T>(path: string, create: boolean, work: (target: string, at: (name: string) => string, directory: FileHandle | null) => Promise<T>): Promise<T> {
    const target = this.resolve(path);
    if (target === this.root) throw new Error(`${path} is not a regular file`);
    return this.#inDirectory(dirname(target), create, (at, directory) => work(at(basename(target)), at, directory));
  }

  async #inDirectory<T>(target: string, create: boolean, work: (at: (name: string) => string, directory: FileHandle | null) => Promise<T>): Promise<T> {
    let path = this.root;
    if (process.platform === 'win32') {
      for (const name of relative(path, target).split(sep).filter(Boolean)) {
        path = join(path, name);
        if (create) {
          await mkdir(path).catch((error: unknown) => {
            if (!hasCode(error, 'EEXIST')) throw error;
          });
        }
        if (!(await lstat(path)).isDirectory() || !isInside(this.root, realpathSync(path))) {
          throw Object.assign(new Error(`${path} is not a workspace directory`), { code: 'ENOTDIR' });
        }
      }
      return work((name) => join(path, name), null);
    }
    let directory = await open(path, DIRECTORY);
    const opened = () => (process.platform === 'linux' ? `/proc/self/fd/${directory.fd}` : path);
    const at = (name: string) => `${opened()}/${name}`;
    try {
      for (const name of relative(path, target).split(sep).filter(Boolean)) {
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
