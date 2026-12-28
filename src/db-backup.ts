import { closeSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { errorMessage } from './logger.js';
import { windowsPrivateStorage } from './windows-storage.js';

const BACKUPS_KEPT = 3;
const BACKUP_SUFFIX = /^\.v\d+-(\d{8}T\d{9}Z)\.bak$/;

function syncDirectory(path: string): void {
  const directory = openSync(path, 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export function backUpDatabase(path: string, version: number): string {
  const backup = `${path}.v${version}-${new Date().toISOString().replace(/[-:.]/g, '')}.bak`;
  const unfinished = `${path}.bak.partial`;
  try {
    if (existsSync(backup)) throw new Error(`${backup} already exists`);
    rmSync(unfinished, { force: true });
    writeFileSync(unfinished, '', { mode: 0o600, flag: 'wx' });
    // VACUUM cannot run inside the transaction of the upgrade, so it needs its own connection.
    const reader = new Database(path, { readonly: true });
    try {
      reader.prepare('VACUUM INTO ?').run(unfinished);
    } finally {
      reader.close();
    }
    if (process.platform === 'win32') windowsPrivateStorage([unfinished], { action: 'publishBackup', destination: backup });
    else {
      renameSync(unfinished, backup);
      syncDirectory(dirname(path));
    }
    return backup;
  } catch (error) {
    removeBackups([unfinished]);
    throw new Error(`the backup failed: ${errorMessage(error)}`, { cause: error });
  }
}

export function removeBackups(backups: string[]): void {
  for (const backup of backups) {
    try {
      rmSync(backup, { force: true });
    } catch {
      continue;
    }
  }
}

export function removeOldBackups(path: string, newest?: string): void {
  const directory = dirname(path);
  const older = readdirSync(directory)
    .filter((name) => name.startsWith(basename(path)) && (newest === undefined || name !== basename(newest)))
    .flatMap((name) => {
      const takenAt = BACKUP_SUFFIX.exec(name.slice(basename(path).length))?.[1];
      return takenAt === undefined ? [] : [{ name, takenAt }];
    })
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  removeBackups(older.slice(newest === undefined ? BACKUPS_KEPT : BACKUPS_KEPT - 1).map(({ name }) => join(directory, name)));
}
