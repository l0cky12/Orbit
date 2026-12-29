// Run with the candidate's bundled Node and SQLite before switching AppImages.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase } from '../dist/db.js';

const folder = mkdtempSync(join(tmpdir(), 'skydocked-check-'));
try {
  const copy = join(folder, 'agentd.sqlite');
  const source = process.argv[2];
  if (source) {
    const reader = new Database(source, { readonly: true, fileMustExist: true });
    try {
      reader.prepare('VACUUM INTO ?').run(copy);
    } finally {
      reader.close();
    }
  }
  const db = openDatabase(copy);
  try {
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('The upgraded database failed its integrity check');
  } finally {
    db.close();
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
