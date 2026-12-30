import { createHash } from 'node:crypto';
import fs, { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { lockHome, openDatabase } from './db.js';
import { errorMessage } from './logger.js';
import { windowsPrivateStorage } from './windows-storage.js';

const FORMAT = 'agentd-backup';
const FORMAT_VERSION = 1;
const DATABASE = 'agentd.sqlite';
const SKILLS = 'skills';
const CHUNK_BYTES = 1 << 20;
const MAX_HEADER_BYTES = 256 << 20;
/** The tables of SCHEMA in db.ts. openDatabase creates a missing table, so without this check any SQLite file would pass as an empty agentd database. */
const TABLES = ['events', 'memories', 'cron_jobs', 'cron_runs', 'routines', 'routine_runs'];

const Format = z.object({ format: z.literal(FORMAT), version: z.number() });
const Header = z.strictObject({
  format: z.literal(FORMAT),
  version: z.literal(FORMAT_VERSION),
  createdAt: z.iso.datetime(),
  agentdVersion: z.string().nullable(),
  databaseBytes: z.number().int().nonnegative(),
  skills: z.array(z.strictObject({ path: z.string(), data: z.string() })),
  checksum: z.string(),
});
/** A backup file is this header as one line of JSON, then the bytes of the database. Base64 in a JSON string would cap the database at about 400 MB. */
export type Header = z.infer<typeof Header>;
type SkillFile = Header['skills'][number];

type Counts = { memories: number; routines: number; skills: number };
type Summary = { file: string; createdAt: string; agentdVersion: string | null; counts: Counts };
export type RestoreOutcome =
  | { state: 'invalid'; file: string; problem: string }
  | ({ state: 'checked'; home: string } & Summary)
  | ({ state: 'restored'; home: string; safetyCopy: string | null } & Summary);

export function checksumOf({ format, version, createdAt, agentdVersion, databaseBytes, skills }: Omit<Header, 'checksum'>, database: Iterable<Uint8Array>): string {
  const hash = createHash('sha256').update(JSON.stringify([format, version, createdAt, agentdVersion, databaseBytes, skills]));
  for (const chunk of database) hash.update(chunk);
  return `sha256:${hash.digest('hex')}`;
}

/** Yields one reused buffer, so each chunk must be used before the next one is read. */
function* chunks(path: string, from = 0): Generator<Buffer> {
  const fd = openSync(path, 'r');
  const buffer = Buffer.alloc(CHUNK_BYTES);
  try {
    for (let position = from; ; ) {
      const read = readSync(fd, buffer, 0, CHUNK_BYTES, position);
      if (read === 0) return;
      yield buffer.subarray(0, read);
      position += read;
    }
  } finally {
    closeSync(fd);
  }
}

function writeAll(fd: number, buffer: Buffer): void {
  for (let offset = 0; offset < buffer.length; ) {
    const written = fs.writeSync(fd, buffer.subarray(offset));
    if (written === 0) throw new Error('Could not finish writing the backup data. Check available disk space.');
    offset += written;
  }
}

function* writing(fd: number, source: Iterable<Buffer>): Generator<Buffer> {
  for (const chunk of source) {
    writeAll(fd, chunk);
    yield chunk;
  }
}

function writeNew<T>(path: string, work: (fd: number) => T): T {
  const fd = openSync(path, 'wx', 0o600);
  try {
    if (process.platform === 'win32') windowsPrivateStorage([path], { action: 'secureFiles' });
    return work(fd);
  } finally {
    closeSync(fd);
  }
}

const PackageFile = z.object({ version: z.string() });

function agentdVersion(): string | null {
  try {
    return PackageFile.parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))).version;
  } catch {
    return null;
  }
}

function inTempFolder<T>(work: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'agentctl-backup-'));
  try {
    if (process.platform === 'win32') windowsPrivateStorage([folder], { action: 'secure' });
    return work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function checkHeaderSize(bytes: number): void {
  if (bytes > MAX_HEADER_BYTES) throw new Error('The backup header exceeds 256 MiB. Back up large skill assets separately and move them out of the skills folder.');
}

function readSkills(root: string): SkillFile[] {
  const files: SkillFile[] = [];
  let bytes = 0;
  function collect(folder: string) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) collect(path);
      if (!entry.isFile()) continue;
      const file = join(root, path);
      // Bound the encoded payload before allocating it, then account for the actual bytes read.
      checkHeaderSize(bytes + 4 * Math.ceil(statSync(file).size / 3));
      const data = readFileSync(file).toString('base64');
      bytes += data.length + Buffer.byteLength(JSON.stringify({ path, data: '' }));
      checkHeaderSize(bytes);
      files.push({ path, data });
    }
  }
  if (existsSync(root)) collect('');
  return files;
}

const countSkills = (skills: SkillFile[]) => skills.filter(({ path }) => /^[^/]+\/SKILL\.md$/.test(path)).length;

function withDatabase<T>(db: Database.Database, work: (db: Database.Database) => T): T {
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Changes the file at `path`: agentd upgrades its schema when it opens it. */
function checkDatabase(path: string): Omit<Counts, 'skills'> {
  try {
    withDatabase(new Database(path, { fileMustExist: true }), (db) => {
      const integrity = db.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error(`the integrity check found ${String(integrity)}`);
      const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all());
      const missing = TABLES.filter((table) => !tables.has(table));
      if (missing.length > 0) throw new Error(`it has no table ${missing.join(', ')}`);
    });
    return withDatabase(openDatabase(path), (db) => {
      const count = (table: string) => Number(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
      return { memories: count('memories'), routines: count('routines') };
    });
  } catch (error) {
    throw new Error(`its database cannot be used: ${errorMessage(error)}`);
  }
}

function readHeaderLine(file: string): { text: string; end: number } {
  const parts: Buffer[] = [];
  let size = 0;
  for (const chunk of chunks(file)) {
    const newline = chunk.indexOf(0x0a);
    const part = newline === -1 ? chunk : chunk.subarray(0, newline);
    size += part.length;
    checkHeaderSize(size);
    parts.push(Buffer.from(part));
    if (newline !== -1) return { text: Buffer.concat(parts).toString('utf8'), end: size + 1 };
  }
  throw new Error('agentctl backup did not write it');
}

function parseHeader(text: string): Header {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('agentctl backup did not write it');
  }
  const format = Format.safeParse(value);
  if (!format.success) throw new Error('agentctl backup did not write it');
  const { version } = format.data;
  if (version !== FORMAT_VERSION) throw new Error(`it has backup format ${version}, and this agentctl reads only format ${FORMAT_VERSION}${version > FORMAT_VERSION ? '. Install a newer agentd' : ''}`);
  const header = Header.safeParse(value);
  if (!header.success) throw new Error(`it is damaged: ${z.prettifyError(header.error)}`);
  return header.data;
}

const unsafePath = (path: string) => path.split('/').some((part) => part === '' || part === '.' || part === '..' || /[\\\0]/.test(part));

type Checked = { valid: true; summary: Summary; header: Header } | { valid: false; problem: string };

/** Copies the database of the backup to `copy` while it checks the file, so the database is read once. */
function check(file: string, copy: string): Checked {
  try {
    const { text, end } = readHeaderLine(file);
    const header = parseHeader(text);
    const found = statSync(file).size - end;
    if (found !== header.databaseBytes) throw new Error(`it is cut off or too long: its database should have ${header.databaseBytes} bytes, and it has ${found}`);
    if (writeNew(copy, (fd) => checksumOf(header, writing(fd, chunks(file, end)))) !== header.checksum) {
      throw new Error('its checksum does not match, so the file changed after agentctl backup wrote it');
    }
    const unsafe = header.skills.find(({ path }) => unsafePath(path));
    if (unsafe) throw new Error(`the skill file ${JSON.stringify(unsafe.path)} does not have a plain path inside the skills folder`);
    const counts = { ...checkDatabase(copy), skills: countSkills(header.skills) };
    return { valid: true, summary: { file, createdAt: header.createdAt, agentdVersion: header.agentdVersion, counts }, header };
  } catch (error) {
    return { valid: false, problem: errorMessage(error) };
  }
}

const defaultFile = (createdAt: string) => `agentd-backup-${createdAt.slice(0, 10)}-${createdAt.slice(11, 19).replaceAll(':', '')}.backup`;

/** VACUUM INTO reads one transaction, so the copy is consistent while agentd writes. A copy of the file could miss what still waits in the WAL. */
export function createBackup(home: string, file: string | undefined): Summary {
  const createdAt = new Date().toISOString();
  const target = resolve(file ?? defaultFile(createdAt));
  const source = join(home, DATABASE);
  if (!existsSync(source)) throw new Error(`${source} does not exist, so there is nothing to back up. Start agentd once, which creates it`);
  if (existsSync(target)) throw new Error(`${target} already exists. Name another file`);
  return inTempFolder((folder) => {
    const copy = join(folder, DATABASE);
    withDatabase(new Database(source, { readonly: true, fileMustExist: true }), (db) => db.prepare('VACUUM INTO ?').run(copy));
    const fields = { format: FORMAT, version: FORMAT_VERSION, createdAt, agentdVersion: agentdVersion(), databaseBytes: statSync(copy).size, skills: readSkills(join(home, SKILLS)) } as const;
    const header = { ...fields, checksum: checksumOf(fields, chunks(copy)) };
    const line = JSON.stringify(header);
    checkHeaderSize(Buffer.byteLength(line));
    let created = false;
    try {
      writeNew(target, (fd) => {
        created = true;
        writeAll(fd, Buffer.from(`${line}\n`));
        for (const chunk of chunks(copy)) writeAll(fd, chunk);
      });
      rmSync(copy);
      const checked = check(target, copy);
      if (!checked.valid) throw new Error(`Could not verify the completed backup: ${checked.problem}`);
      return checked.summary;
    } catch (error) {
      if (created) rmSync(target, { force: true });
      throw error;
    }
  });
}

function lockStoppedHome(home: string) {
  try {
    return lockHome(home);
  } catch (error) {
    throw new Error(
      `${errorMessage(error)}. Stop agentd first, for example with systemctl --user stop agentd or by quitting Skydocked, and run agentctl restore again. ` +
        'agentctl restores only while agentd is stopped, because a running agentd keeps agentd.sqlite open and would write over the restored data or damage it',
      { cause: error },
    );
  }
}

/** Moves the old data aside and the new data in. A failed move puts back every move before it. */
function swapIn(home: string, staging: string, safetyCopy: string): string | null {
  const old = [DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, SKILLS].filter((name) => existsSync(join(home, name)));
  const move = (from: string, to: string, name: string): [string, string] => [join(from, name), join(to, name)];
  const moves = [...old.map((name) => move(home, safetyCopy, name)), move(staging, home, DATABASE), move(staging, home, SKILLS)];
  if (old.length > 0) mkdirSync(safetyCopy, { recursive: true, mode: 0o700 });
  const done: [string, string][] = [];
  try {
    for (const [from, to] of moves) {
      renameSync(from, to);
      done.push([from, to]);
    }
  } catch (error) {
    for (const [from, to] of done.reverse()) renameSync(to, from);
    throw new Error(`agentctl could not put the backup in place, and left the data as it was: ${errorMessage(error)}`, { cause: error });
  }
  return old.length > 0 ? safetyCopy : null;
}

function restoreInto(home: string, file: string): RestoreOutcome {
  const created = mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') windowsPrivateStorage([home], { action: created ? 'secure' : 'check' });
  const lock = lockStoppedHome(home);
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const staging = join(home, `.restore-${stamp}`);
  try {
    mkdirSync(join(staging, SKILLS), { recursive: true, mode: 0o700 });
    const checked = check(file, join(staging, DATABASE));
    if (!checked.valid) return { state: 'invalid', file, problem: checked.problem };
    for (const { path, data } of checked.header.skills) {
      const target = join(staging, SKILLS, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeNew(target, (fd) => writeAll(fd, Buffer.from(data, 'base64')));
    }
    return { state: 'restored', home, ...checked.summary, safetyCopy: swapIn(home, staging, join(home, 'before-restore', stamp)) };
  } finally {
    rmSync(staging, { recursive: true, force: true });
    lock.close();
  }
}

export function restore(home: string, file: string | undefined, { dryRun }: { dryRun: boolean }): RestoreOutcome {
  if (file === undefined) throw new Error('name a backup file: agentctl restore <file> [--dry-run]');
  const path = resolve(file);
  if (!dryRun) return restoreInto(home, path);
  const checked = inTempFolder((folder) => check(path, join(folder, DATABASE)));
  return checked.valid ? { state: 'checked', home, ...checked.summary } : { state: 'invalid', file: path, problem: checked.problem };
}

const countLines = ({ memories, routines, skills }: Counts) => [`memories  ${memories}`, `routines  ${routines}`, `skills    ${skills}`];

export const renderBackup = ({ file, counts }: Summary) => [`Saved ${file}`, ...countLines(counts)].join('\n');

export function renderRestore(outcome: RestoreOutcome): string {
  switch (outcome.state) {
    case 'invalid':
      return `${outcome.file} is not a valid backup, so agentctl changed nothing: ${outcome.problem}`;
    case 'checked':
      return [
        `${outcome.file} is a valid backup from agentd ${outcome.agentdVersion ?? 'of an unknown version'}, made ${outcome.createdAt}.`,
        `agentctl restore would replace the database and the skills in ${outcome.home} with:`,
        ...countLines(outcome.counts),
        'Nothing changed, because of --dry-run.',
      ].join('\n');
    case 'restored':
      return [
        `Restored ${outcome.file} into ${outcome.home}:`,
        ...countLines(outcome.counts),
        outcome.safetyCopy === null ? 'There was no data to keep from before.' : `The data from before is in ${outcome.safetyCopy}. To go back, stop agentd and move those files into ${outcome.home}.`,
      ].join('\n');
    default:
      return outcome satisfies never;
  }
}
