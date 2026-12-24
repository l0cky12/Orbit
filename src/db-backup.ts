import { readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { errorMessage } from './logger.js';

const BACKUPS_KEPT = 3;
const BACKUP_SUFFIX = /^\.v\d+-(\d{8}T\d{9}Z)\.bak$/;

export function newBackupPath(path: string, version: number): string {
  return `${path}.v${version}-${new Date().toISOString().replace(/[-:.]/g, '')}.bak`;
}

export function backUpDatabase(path: string, backup: string): void {
  const unfinished = `${path}.bak.partial`;
  try {
    rmSync(unfinished, { force: true });
    writeFileSync(unfinished, '', { mode: 0o600, flag: 'wx' });
    // VACUUM cannot run inside the transaction of the upgrade, so it needs its own connection.
    const reader = new Database(path, { readonly: true });
    try {
      reader.prepare('VACUUM INTO ?').run(unfinished);
    } finally {
      reader.close();
    }
    renameSync(unfinished, backup);
  } catch (error) {
    rmSync(unfinished, { force: true });
    throw new Error(`the backup failed: ${errorMessage(error)}`, { cause: error });
  }
}

export function removeOldBackups(path: string, newest: string): void {
  const directory = dirname(path);
  const older = readdirSync(directory)
    .filter((name) => name.startsWith(basename(path)) && name !== basename(newest))
    .flatMap((name) => {
      const takenAt = BACKUP_SUFFIX.exec(name.slice(basename(path).length))?.[1];
      return takenAt === undefined ? [] : [{ name, takenAt }];
    })
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  for (const { name } of older.slice(BACKUPS_KEPT - 1)) rmSync(join(directory, name));
}
