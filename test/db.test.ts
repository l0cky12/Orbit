import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, vi } from 'vitest';
import { openDatabase, SCHEMA, type Db } from '../src/db.js';
import { BEFORE_MEMORY_SOURCES, allowOtherReaders, closeLater, expectPrivateFile, makeHome, onFileFinished, root } from './helpers.js';

const makePath = () => join(makeHome().path, 'agentd.sqlite');
const permissions = (path: string) => process.platform === 'win32' ? execFileSync('icacls.exe', [path], { encoding: 'utf8' }) : statSync(path).mode & 0o777;
const versionOf = (db: Db) => db.pragma('user_version', { simple: true });
const CURRENT = 15;
const filesOf = (path: string) => readdirSync(dirname(path)).filter((name) => name.startsWith('agentd.sqlite')).sort();
const backupsOf = (path: string) => filesOf(path).filter((name) => name.includes('.bak')).map((name) => join(dirname(path), name));

const TABLES = ['events', 'memories', 'cron_jobs', 'routine_runs'];
const contentOf = (db: Db) => Object.fromEntries(TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));

function makeOldDatabase(path: string): Db {
  const old = closeLater(new Database(path));
  old.pragma('journal_mode = WAL');
  old.exec(SCHEMA);
  old.exec(`
    INSERT INTO memories (text, session_id, call_id, created_at) VALUES ('likes tea', 's', '1', '2026-01-01'), ('Likes tea.', 's', '2', '2026-01-02'), ('is in Lyon', 's', '3', '2026-01-03');
    INSERT INTO events (session_id, kind, body, created_at) VALUES ('s', 'session_created', '{"title":"old"}', '2026-01-01');
    INSERT INTO cron_jobs VALUES ('job', '0 9 * * *', 'UTC', 'hello', NULL, '2026-01-01');
    INSERT INTO routine_runs VALUES ('z', 'r', 'manual', NULL, '2026-01-01', 's'), ('gone', 'r', 'manual', NULL, '2026-01-02', 's'), ('a', 'r', 'manual', NULL, '2026-01-03', 's');
    DELETE FROM routine_runs WHERE id = 'gone';
  `);
  return old;
}

const addJob = (id: string) => `INSERT INTO cron_jobs VALUES ('${id}', '0 9 * * *', 'UTC', 'hello', NULL, '2026-01-01')`;
const jobsIn = (db: Db) => db.prepare('SELECT id FROM cron_jobs ORDER BY rowid').pluck().all();

async function writeSlowly(path: string, sql: string): Promise<void> {
  const script = `
    const db = new (require('better-sqlite3'))(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    db.exec(process.argv[2]);
    process.stdout.write('locked');
    setTimeout(() => db.exec('COMMIT'), 3_000);`;
  const child = spawn(process.execPath, ['-e', script, path, sql], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  onFileFinished(async () => void child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  const impatient = new Database(path, { timeout: 0 });
  try {
    impatient.exec('BEGIN IMMEDIATE');
  } catch (error) {
    if ((error as { code?: string }).code === 'SQLITE_BUSY') return;
    throw error;
  } finally {
    impatient.close();
  }
  throw new Error('the other program does not hold the lock');
}

describe('a locked database', () => {
  it('waits for a short lock of another program', async ({ expect }) => {
    const path = makePath();
    const db = closeLater(openDatabase(path));
    await writeSlowly(path, addJob('theirs'));
    db.exec(addJob('ours'));
    expect(jobsIn(db)).toEqual(['theirs', 'ours']);
  });

  it('waits for a short lock while it upgrades, and backs up what the other program wrote', async ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path);
    await writeSlowly(path, addJob('theirs'));
    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(CURRENT);
    expect(jobsIn(db)).toEqual(['job', 'theirs']);
    expect(jobsIn(closeLater(new Database(backupsOf(path)[0]!, { readonly: true })))).toEqual(['job', 'theirs']);
  });

  it('does not upgrade when another program upgrades it first', async ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    const before = contentOf(old);
    await writeSlowly(path, 'PRAGMA user_version = 99');
    expect(() => openDatabase(path)).toThrow('so it was left unchanged: another program changed its version');
    expect(versionOf(old)).toBe(99);
    expect(contentOf(old)).toEqual(before);
    expect(backupsOf(path)).toEqual([]);
  });
});

describe('an upgrade', () => {
  it.for([
    { version: 6, alerts: false, followUps: false },
    { version: 7, alerts: true, followUps: false },
    { version: 7, alerts: false, followUps: true },
    { version: 8, alerts: true, followUps: true },
    { version: 9, alerts: true, followUps: true },
    { version: 10, alerts: true, followUps: true },
  ])('keeps saved data upgrading version $version with alerts $alerts and queues $followUps', ({ version, alerts, followUps }, { expect }) => {
    const path = makePath();
    const old = openDatabase(path);
    old.exec(`
      DROP TRIGGER call_created;
      DROP TRIGGER chat_task_created;
      DROP TRIGGER chat_waiting;
      DROP TRIGGER chat_consumed;
      DROP INDEX chat_by_turn;
      DROP TABLE chat_tasks;
      DROP TABLE chat_pending;
    `);
    if (version < 10) old.exec(`
      DROP TABLE routine_suggestion_settings;
      DROP TABLE routine_suggestion_reads;
      DROP TABLE routine_suggestion_starters;
      DROP TABLE routine_suggestion_dismissals;
      DROP TABLE routine_suggestion_days;
      DROP TABLE routine_suggestion_offers;
      DROP INDEX timed_routines_by_google_prompt;
      DROP TABLE routine_read_bindings;
    `);
    old.exec(`
      INSERT INTO routines VALUES ('routine', 'Check the report', 'Count rows', '{}', 1, NULL, '2026-01-01', '2026-01-01');
      INSERT INTO routine_runs (id, routine_id, trigger, started_at, session_id)
        VALUES ('run', 'routine', 'manual', '2026-01-01', 'session');
    `);
    if (alerts) {
      old.exec(`
        INSERT INTO routine_alerts VALUES ('routine', '17', 'generation');
        UPDATE routine_runs SET alert_generation = 'generation' WHERE id = 'run';
      `);
    } else {
      old.exec('DROP TABLE routine_alerts; ALTER TABLE routine_runs DROP COLUMN alert_generation;');
    }
    if (followUps) {
      old.exec(`
        INSERT INTO chat_follow_up_queues VALUES ('local', 'session', 1);
        INSERT INTO chat_follow_ups (owner, session_id, id, text) VALUES
          ('local', 'session', 'later', 'Count more rows'),
          ('local', 'session', 'cancelled', NULL);
      `);
    } else {
      old.exec('DROP TABLE chat_follow_ups; DROP TABLE chat_follow_up_queues;');
    }
    if (version < 9) old.exec('DROP TABLE retired_chat_queues');
    else old.exec("INSERT INTO retired_chat_queues VALUES ('local', 'retired', NULL)");
    old.exec(BEFORE_MEMORY_SOURCES);
    old.pragma(`user_version = ${version}`);
    old.close();

    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(CURRENT);
    expect(db.prepare('SELECT owner, session_id FROM retired_chat_queues').all()).toEqual(
      version < 9 ? [] : [{ owner: 'local', session_id: 'retired' }],
    );
    expect(db.prepare('SELECT consent FROM routine_suggestion_settings').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM routine_read_bindings').all()).toEqual([]);
    expect(db.prepare('SELECT alert_generation FROM routine_runs WHERE id = ?').pluck().get('run')).toBe(alerts ? 'generation' : null);
    expect(db.prepare('SELECT routine_id, value, generation FROM routine_alerts').all()).toEqual(
      alerts ? [{ routine_id: 'routine', value: '17', generation: 'generation' }] : [],
    );
    expect(db.prepare('SELECT owner, session_id, paused FROM chat_follow_up_queues').all()).toEqual(
      followUps ? [{ owner: 'local', session_id: 'session', paused: 1 }] : [],
    );
    expect(db.prepare('SELECT id, text FROM chat_follow_ups ORDER BY position').all()).toEqual(
      followUps ? [{ id: 'later', text: 'Count more rows' }, { id: 'cancelled', text: null }] : [],
    );
  });

  it('adds trigger tables without losing the version 5 dictionary', ({ expect }) => {
    const path = makePath();
    const old = openDatabase(path);
    old.exec(`
      DROP TABLE routine_alerts; ALTER TABLE routine_runs DROP COLUMN alert_generation;
      DROP TABLE trigger_events; DROP TABLE trigger_seen; DROP TABLE trigger_polls;
      INSERT INTO dictionary_words VALUES ('skydocked', 'Skydocked');
      DROP TRIGGER call_created; ALTER TABLE chat_tasks DROP COLUMN call;
      ${BEFORE_MEMORY_SOURCES}
      PRAGMA user_version = 5;
    `);
    old.close();

    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(CURRENT);
    expect(db.prepare('SELECT word FROM dictionary_words').pluck().get()).toBe('Skydocked');
    for (const table of ['trigger_events', 'trigger_seen', 'trigger_polls']) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  });

  it('adds the dictionary to version 4, and keeps a skill off whose newest version the user had rejected', ({ expect }) => {
    const path = makePath();
    const old = openDatabase(path);
    old.exec(`
      DROP TABLE routine_alerts; ALTER TABLE routine_runs DROP COLUMN alert_generation;
      DROP TABLE trigger_events; DROP TABLE trigger_seen; DROP TABLE trigger_polls;
      DROP TABLE dictionary_words;
      INSERT INTO skill_decisions VALUES
        ('a', 'approved-again', 'Codex', 'rejected', '2026-01-01'), ('b', 'approved-again', 'Codex', 'approved', '2026-01-02'),
        ('c', 'one-copy', 'Codex', 'approved', '2026-01-01'), ('d', 'one-copy', 'Grok', 'rejected', '2026-01-02'),
        ('e', 'rejected-update', 'Codex', 'approved', '2026-01-01'), ('f', 'rejected-update', 'Codex', 'rejected', '2026-01-02'),
        ('g', 'spam', 'Codex', 'rejected', '2026-01-01'), ('h', 'spam', 'Grok', 'rejected', '2026-01-02');
      DROP TRIGGER call_created; ALTER TABLE chat_tasks DROP COLUMN call;
      ${BEFORE_MEMORY_SOURCES}
      PRAGMA user_version = 4;
    `);
    old.close();

    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(CURRENT);
    expect(db.prepare('SELECT source, slug, enabled FROM skill_access').all()).toEqual(['rejected-update', 'spam'].map((slug) => ({ source: 'provider', slug, enabled: 0 })));
    expect(db.prepare('SELECT word FROM dictionary_words').all()).toEqual([]);
  });

  it('keeps the data, and leaves a private backup of the old version that includes the write-ahead log', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    const before = contentOf(old);
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);

    const db = closeLater(openDatabase(path));
    expect(versionOf(db)).toBe(CURRENT);
    expect(contentOf(db)).toMatchObject({ ...before, memories: [{ id: 1, text: 'likes tea' }, { id: 3, text: 'is in Lyon' }] });

    const [backup, ...others] = backupsOf(path);
    expect(others).toEqual([]);
    expect(backup).toMatch(/agentd\.sqlite\.v0-\d{8}T\d{9}Z\.bak$/);
    expectPrivateFile(backup!);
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
    expect(versionOf(db)).toBe(CURRENT);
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
    expect(() => openDatabase(path)).toThrow(new RegExp(`^could not upgrade the database from version 0 to version ${CURRENT}, so it was left unchanged: .*already exists`));
    expect({ schema: schema(), content: contentOf(old) }).toEqual(before);
    expect(versionOf(old)).toBe(0);
    expect(backupsOf(path)).toEqual(backups);
    old.exec('DROP INDEX one_memory_per_fact');
    expect(versionOf(closeLater(openDatabase(path)))).toBe(CURRENT);
  });

  it('keeps at most four backups when upgrades keep being interrupted', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path).exec('CREATE INDEX one_memory_per_fact ON memories (text)');
    const left = [1, 2, 3, 4, 5, 6].map((day) => `${path}.v0-2026010${day}T000000000Z.bak`);
    for (const backup of left) writeFileSync(backup, '');
    expect(() => openDatabase(path)).toThrow('could not upgrade');
    expect(backupsOf(path)).toEqual(left.slice(-3));
  });

  it('starts even if it cannot remove an old backup', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path);
    for (const day of [1, 2, 3, 4]) mkdirSync(`${path}.v0-2026010${day}T000000000Z.bak`);
    expect(versionOf(closeLater(openDatabase(path)))).toBe(CURRENT);
  });

  it('changes nothing when the commit fails', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    old.pragma('journal_mode = DELETE');
    const before = contentOf(old);
    old.exec('BEGIN');
    old.prepare('SELECT * FROM events').all();
    expect(() => openDatabase(path)).toThrow(`could not upgrade the database from version 0 to version ${CURRENT}, so it was left unchanged: database is locked`);
    old.exec('COMMIT');
    expect(versionOf(old)).toBe(0);
    expect(contentOf(old)).toEqual(before);
    expect(backupsOf(path)).toEqual([]);
  });

  it('keeps the backup when it cannot tell whether the commit reached the disk', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path).exec(`
      CREATE TABLE parents (id INTEGER PRIMARY KEY);
      CREATE TABLE children (parent INTEGER REFERENCES parents (id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER fail_at_commit AFTER DELETE ON memories BEGIN INSERT INTO children VALUES (1); END`);
    expect(() => openDatabase(path)).toThrow(new RegExp(`^could not confirm the upgrade of the database from version 0 to version ${CURRENT}\\. The old version is in .*\\.bak: FOREIGN KEY constraint failed$`));
    expect(backupsOf(path)).toHaveLength(1);
  });

  it('never replaces an earlier backup', ({ expect }) => {
    const path = makePath();
    makeOldDatabase(path);
    const earlier = `${path}.v0-20260101T000000000Z.bak`;
    writeFileSync(earlier, 'earlier');
    vi.useFakeTimers({ now: new Date('2026-01-01'), toFake: ['Date'] });
    try {
      expect(() => openDatabase(path)).toThrow(/the backup failed: .* already exists/);
    } finally {
      vi.useRealTimers();
    }
    expect(readFileSync(earlier, 'utf8')).toBe('earlier');
  });

  it('does not start without its backup', ({ expect }) => {
    const path = makePath();
    const old = makeOldDatabase(path);
    const before = contentOf(old);
    if (process.platform === 'win32') mkdirSync(path + '.bak.partial');
    else chmodSync(dirname(path), 0o500);
    try {
      expect(() => openDatabase(path)).toThrow(/so it was left unchanged: the backup failed: /);
    } finally {
      if (process.platform !== 'win32') chmodSync(dirname(path), 0o700);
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
    expect(() => openDatabase(path)).toThrow(`the database has version 99, but this agentd knows only version ${CURRENT}. Install a newer agentd.`);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(filesOf(path)).toEqual(['agentd.sqlite']);
  });

  it('leaves the write-ahead log of a newer agentd that crashed as it is', ({ expect }) => {
    const running = makePath();
    const newer = closeLater(openDatabase(running));
    newer.pragma('user_version = 99');
    newer.exec(addJob('job'));
    const path = makePath();
    const files = [path, `${path}-wal`];
    copyFileSync(running, path);
    copyFileSync(`${running}-wal`, `${path}-wal`);
    for (const file of files) allowOtherReaders(file, 0o640);
    const access = files.map(permissions);
    if (process.platform !== 'win32') expect(access).toEqual([0o640, 0o640]);
    const before = files.map((file) => readFileSync(file, 'base64'));
    expect(() => openDatabase(path)).toThrow('the database has version 99');
    expect(files.map((file) => readFileSync(file, 'base64'))).toEqual(before);
    expect(files.map(permissions)).toEqual(access);
    expect(backupsOf(path)).toEqual([]);
  });
});

it('keeps the database and its write-ahead log private', ({ expect }) => {
  const path = makePath();
  const db = closeLater(openDatabase(path));
  db.exec(addJob('job'));
  const checkFiles = () => {
    expect(filesOf(path)).toEqual(['agentd.sqlite', 'agentd.sqlite-shm', 'agentd.sqlite-wal']);
    for (const name of filesOf(path)) expectPrivateFile(join(dirname(path), name));
  };
  checkFiles();
  for (const name of filesOf(path)) allowOtherReaders(join(dirname(path), name));
  closeLater(openDatabase(path));
  checkFiles();
});

it('leaves every byte intact on repeated refusals of a newer database', ({ expect }) => {
  for (const journal of ['DELETE', 'WAL']) {
    for (const version of [CURRENT + 1, 2_147_483_647]) {
      const path = makePath();
      const future = new Database(path);
      future.pragma('journal_mode = ' + journal);
      future.exec("CREATE TABLE inbox (message TEXT); INSERT INTO inbox VALUES ('pending 🪐')");
      future.pragma('user_version = ' + version);
      future.close();
      const before = readFileSync(path);
      for (let retry = 0; retry < 2; retry++) {
        expect(() => openDatabase(path)).toThrow('the database has version ' + version);
        expect(readFileSync(path).equals(before), journal + ' v' + version).toBe(true);
        expect(backupsOf(path)).toEqual([]);
      }
    }
  }
});
