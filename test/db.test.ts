import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it } from 'vitest';
import { BUSY_TIMEOUT_MS, openDatabase, type Db } from '../src/db.js';
import { makeHome, onFileFinished, root } from './helpers.js';

const makePath = () => join(makeHome().path, 'agentd.sqlite');
const modeOf = (path: string) => statSync(path).mode & 0o777;
const versionOf = (db: Db) => db.pragma('user_version', { simple: true });
const filesOf = (path: string) => readdirSync(dirname(path)).filter((name) => name.startsWith('agentd.sqlite')).sort();
const backupsOf = (path: string) => filesOf(path).filter((name) => name.includes('.bak')).map((name) => join(dirname(path), name));

function closeLater(db: Db): Db {
  onFileFinished(async () => void db.close());
  return db;
}

const TABLES = ['events', 'memories', 'cron_jobs', 'routine_runs'];
const contentOf = (db: Db) => Object.fromEntries(TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));

// The schema of version 0 is the current one without the columns that the first migration adds.
function makeOldDatabase(path: string): Db {
  openDatabase(path).close();
  const old = closeLater(new Database(path));
  old.exec(`
    DROP INDEX one_memory_per_fact;
    ALTER TABLE memories DROP COLUMN category;
    ALTER TABLE memories DROP COLUMN subject;
    ALTER TABLE memories DROP COLUMN updated_at;
    ALTER TABLE memories DROP COLUMN fact_key;
    INSERT INTO memories (text, session_id, call_id, created_at) VALUES ('likes tea', 's', '1', '2026-01-01'), ('Likes tea.', 's', '2', '2026-01-02'), ('is in Lyon', 's', '3', '2026-01-03');
    INSERT INTO events (session_id, kind, body, created_at) VALUES ('s', 'session_created', '{"title":"old"}', '2026-01-01');
    INSERT INTO cron_jobs VALUES ('job', '0 9 * * *', 'UTC', 'hello', NULL, '2026-01-01');
    INSERT INTO routine_runs VALUES ('z', 'r', 'manual', NULL, '2026-01-01', 's'), ('gone', 'r', 'manual', NULL, '2026-01-02', 's'), ('a', 'r', 'manual', NULL, '2026-01-03', 's');
    DELETE FROM routine_runs WHERE id = 'gone';
    PRAGMA user_version = 0;
  `);
  return old;
}

async function holdWriteLock(path: string, ms: number): Promise<void> {
  const script = `
    const db = new (require('better-sqlite3'))(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.stdout.write('locked');
    setTimeout(() => db.exec('COMMIT'), Number(process.argv[2]));`;
  const child = spawn(process.execPath, ['-e', script, path, String(ms)], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  onFileFinished(async () => void child.kill('SIGKILL'));
  await once(child.stdout, 'data');
}

describe('a locked database', () => {
  it('waits for a short lock of another program', async ({ expect }) => {
    const path = makePath();
    const db = closeLater(openDatabase(path));
    expect(db.pragma('busy_timeout', { simple: true })).toBe(BUSY_TIMEOUT_MS);
    await holdWriteLock(path, 1_500);
    const impatient = closeLater(new Database(path, { timeout: 0 }));
    expect(() => impatient.exec('BEGIN IMMEDIATE')).toThrow('database is locked');
    db.exec(`INSERT INTO cron_jobs VALUES ('job', '0 9 * * *', 'UTC', 'hello', NULL, '2026-01-01')`);
    expect(db.prepare('SELECT id FROM cron_jobs').all()).toEqual([{ id: 'job' }]);
  });

  it('waits for a short lock while it upgrades', async ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path).close();
    await holdWriteLock(path, 1_500);
    expect(versionOf(closeLater(openDatabase(path)))).toBe(1);
  });
});

describe('an upgrade', () => {
  it('keeps the data, and leaves a private backup of the old version that includes the write-ahead log', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    const before = contentOf(old);
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);

    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(1);
    expect(contentOf(db)).toMatchObject({ ...before, memories: [{ id: 1, text: 'likes tea' }, { id: 3, text: 'is in Lyon' }] });

    const [backup, ...others] = backupsOf(path);
    expect(others).toEqual([]);
    expect(backup).toMatch(/agentd\.sqlite\.v0-\d{8}T\d{9}Z\.bak$/);
    expect(modeOf(backup!)).toBe(0o600);
    const saved = closeLater(new Database(backup!, { readonly: true }));
    expect(saved.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(versionOf(saved)).toBe(0);
    expect(contentOf(saved)).toEqual(before);
  });

  it('can start again from a backup', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path).close();
    openDatabase(path).close();
    const restored = makePath();
    renameSync(backupsOf(path)[0]!, restored);
    const db = closeLater(openDatabase(restored));
    expect(versionOf(db)).toBe(1);
    expect(db.prepare('SELECT text FROM memories ORDER BY id').pluck().all()).toEqual(['likes tea', 'is in Lyon']);
    expect(db.prepare('SELECT id FROM routine_runs ORDER BY rowid').pluck().all()).toEqual(['z', 'a']);
  });

  it('makes no backup for a new or a current database', ({ expect }) => {
    const path = makePath();
    openDatabase(path).close();
    openDatabase(path).close();
    expect(filesOf(path)).toEqual(['agentd.sqlite']);
  });

  it('keeps the three newest backups, and files that it did not make', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path).close();
    const names = ['v0-20260103T000000000Z.bak', 'v1-20260101T000000000Z.bak', 'v0-20260102T000000000Z.bak', 'mine.bak'];
    for (const name of names) writeFileSync(`${path}.${name}`, '');
    openDatabase(path).close();
    expect(backupsOf(path).map((backup) => backup.slice(path.length + 1))).toEqual(['mine.bak', 'v0-20260102T000000000Z.bak', 'v0-20260103T000000000Z.bak', expect.stringMatching(/^v0-/)]);
  });

  it('changes nothing when a migration fails', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    old.exec('DROP TABLE cron_runs; CREATE INDEX one_memory_per_fact ON memories (text)');
    const schema = () => old.prepare('SELECT * FROM sqlite_schema').all();
    const before = { schema: schema(), content: contentOf(old) };
    const backups = [1, 2, 3].map((day) => `${path}.v0-2026010${day}T000000000Z.bak`);
    for (const backup of backups) writeFileSync(backup, '');
    expect(() => openDatabase(path)).toThrow(/^could not upgrade the database from version 0 to version 1, so it was left unchanged: .*already exists/);
    expect({ schema: schema(), content: contentOf(old) }).toEqual(before);
    expect(versionOf(old)).toBe(0);
    expect(backupsOf(path)).toEqual(backups);
  });

  it('changes nothing when the commit fails', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    old.pragma('journal_mode = DELETE');
    const before = contentOf(old);
    old.exec('BEGIN');
    old.prepare('SELECT * FROM events').all();
    expect(() => openDatabase(path)).toThrow('could not upgrade the database from version 0 to version 1, so it was left unchanged: database is locked');
    old.exec('COMMIT');
    expect(versionOf(old)).toBe(0);
    expect(contentOf(old)).toEqual(before);
    expect(backupsOf(path)).toEqual([]);
  });

  it('does not start without its backup', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    const before = contentOf(old);
    chmodSync(dirname(path), 0o500);
    try {
      expect(() => openDatabase(path)).toThrow(/so it was left unchanged: the backup failed: /);
    } finally {
      chmodSync(dirname(path), 0o700);
    }
    expect(versionOf(old)).toBe(0);
    expect(contentOf(old)).toEqual(before);
  });

  it('leaves the database of a newer agentd as it is', ({ expect }) => {
    const path = makePath();
    const newer = new Database(path);
    newer.exec('CREATE TABLE future (text TEXT); PRAGMA user_version = 99');
    newer.close();
    const before = readFileSync(path);
    expect(() => openDatabase(path)).toThrow('the database has version 99, but this agentd knows only version 1. Install a newer agentd.');
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(filesOf(path)).toEqual(['agentd.sqlite']);
  });
});

it('keeps the database and its write-ahead log private', ({ expect }) => {
  const path = makePath();
  const db = closeLater(openDatabase(path));
  db.exec(`INSERT INTO cron_jobs VALUES ('job', '0 9 * * *', 'UTC', 'hello', NULL, '2026-01-01')`);
  expect(filesOf(path).map((name) => [name, modeOf(join(dirname(path), name))])).toEqual([['agentd.sqlite', 0o600], ['agentd.sqlite-shm', 0o600], ['agentd.sqlite-wal', 0o600]]);
});
