import { hash, randomBytes, randomUUID, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { assertPrivate, writePrivateJson } from '../config.js';
import type { Db } from '../db.js';
import { windowsPrivateStorage } from '../windows-storage.js';

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const Account = z.object({ id: z.uuid(), email: Email });
export const DeviceToken = z.string().regex(/^oh_[A-Za-z0-9_-]{43}$/);
const Settings = z.strictObject({
  account: Account,
  port: z.int().min(0).max(65535),
  salt: z.hex().length(32),
  passwordHash: z.hex().length(64),
  devices: z.record(z.hex().length(64), z.int().positive()),
});
const accountPath = (home: string) => join(home, 'home-account.json');
export const sessionPath = (home: string) => join(home, 'home-session.json');

function readPrivate<T>(path: string, schema: z.ZodType<T>): T | null {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return null;
  if (!stats.isFile()) throw new Error(`${path} must be a regular file`);
  assertPrivate(path);
  try {
    return schema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    throw new Error(`Cannot read ${path}. Check the file and its contents.`);
  }
}

export function createPrivate(home: string, path: string, value: unknown): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') windowsPrivateStorage([home], { action: 'secure' });
  writeFileSync(path, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx', flush: true });
}

const scryptAsync = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);
const derive = (password: string, salt: string) =>
  scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });

function hasRows(db: Db, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)
    && !!db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get();
}

function requireEmpty(db: Db) {
  const owned = [
    'home_owner', 'home_departure', 'home_profile', 'agents', 'events', 'memories', 'routines', 'cron_jobs', 'dictionary_words', 'rooms',
    'skill_pack_downloads', 'skill_pack_sources', 'skill_pack_files',
  ];
  if (owned.some((table) => hasRows(db, table))) throw new Error('Set up Skydocked Home in an empty daemon directory. Do not replace an existing account.');
}

// The database can outlive its settings file or be restored from a backup.
export function bindAccount(home: string, db: Db, managedId?: string) {
  const owner = loadAccount(home);
  if (managedId !== undefined && (owner || !Account.shape.id.safeParse(managedId).success)) {
    throw new Error('Skydocked Cloud needs a dedicated workspace and a valid account ID.');
  }
  const accountId = managedId ?? owner?.account.id;
  if (hasRows(db, 'home_owner')) {
    const match = db.prepare('SELECT 1 FROM home_owner WHERE account_id = ?').get(accountId ?? '');
    if (!match) throw new Error('Restore the original Skydocked Home account for this database.');
  } else if (accountId) {
    requireEmpty(db);
    db.exec('CREATE TABLE IF NOT EXISTS home_owner (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), account_id TEXT NOT NULL) STRICT');
    db.prepare('INSERT INTO home_owner VALUES (1, ?)').run(accountId);
  }
  return owner;
}

export async function initHome(home: string, email: string, password: string, port = 7721) {
  const address = Email.safeParse(email);
  if (!address.success) throw new Error('Enter a valid email address.');
  if (!Settings.shape.port.safeParse(port).success) throw new Error('Use a port between 0 and 65535.');
  if (password.length < 12 || password.length > 1024) throw new Error('Use a password between 12 and 1024 characters.');
  const file = join(home, 'agentd.sqlite');
  if (existsSync(file)) {
    const db = new Database(file, { readonly: true });
    try {
      requireEmpty(db);
    } finally {
      db.close();
    }
  }
  const account = { id: randomUUID(), email: address.data };
  const salt = randomBytes(16).toString('hex');
  const passwordHash = (await derive(password, salt)).toString('hex');
  createPrivate(home, accountPath(home), { account, port, salt, passwordHash, devices: {} });
  return { account, port };
}

const Credentials = z.object({ email: z.string().max(254), password: z.string().max(1024) });
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;

export function loadAccount(home: string) {
  const path = accountPath(home);
  const settings = readPrivate(path, Settings);
  if (!settings) return null;
  const { account, port, salt, passwordHash } = settings;

  // A downgraded workspace gateway accepts every grant in settings.devices.
  // Keep sync grants in a separate, account-bound file it never reads.
  const syncFile = join(home, `home-sync-devices-${account.id}.json`);
  let syncDevices = readPrivate(syncFile, Settings.shape.devices) ?? {};
  const save = (devices: Record<string, number>, syncOnly: boolean) => {
    if (syncOnly) {
      writePrivateJson(syncFile, devices);
      syncDevices = devices;
      return;
    }
    writePrivateJson(path, { ...settings, devices });
    settings.devices = devices;
  };

  return {
    account,
    port,
    async login(input: unknown, signal: AbortSignal, syncOnly = false) {
      const credentials = Credentials.safeParse(input);
      if (!credentials.success) return null;
      const { email, password } = credentials.data;
      const matches = timingSafeEqual(await derive(password, salt), Buffer.from(passwordHash, 'hex'));
      if (signal.aborted || !matches || email.trim().toLowerCase() !== account.email) return null;
      const token = (syncOnly ? 'os_' : 'oh_') + randomBytes(32).toString('base64url');
      const devices = Object.fromEntries(Object.entries(syncOnly ? syncDevices : settings.devices).filter(([, expires]) => expires > Date.now()));
      devices[hash('sha256', token)] = Date.now() + SESSION_MS;
      save(devices, syncOnly);
      return { account, token };
    },
    authenticate(authorization: string | undefined) {
      if (!authorization?.startsWith('Bearer ')) return null;
      // The scope prefix is bound to the stored digest along with the random token.
      const token = authorization.slice(7);
      const id = hash('sha256', token);
      const syncOnly = token.startsWith('os_');
      const expires = (syncOnly ? syncDevices : settings.devices)[id];
      return expires && expires > Date.now() ? { id, expires, syncOnly } : null;
    },
    syncGrants() {
      return Object.entries(syncDevices).filter(([, expires]) => expires > Date.now());
    },
    revoke(id: string, syncOnly = false) {
      const devices = { ...(syncOnly ? syncDevices : settings.devices) };
      delete devices[id];
      save(devices, syncOnly);
    },
  };
}

export function homeOrigin(server: string): string {
  const url = URL.parse(server);
  const loopback = /^http:\/\/(127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(server);
  if (!url || !/^https?:\/\/[^\s/@?#\\]+\/?$/.test(server) || (url.protocol !== 'https:' && !loopback)) {
    throw new Error('Use an HTTPS server address without credentials, path, query or fragment. HTTP is only allowed on 127.0.0.1 or [::1].');
  }
  return url.origin;
}

const Session = z.strictObject({ server: z.string().transform(homeOrigin), token: DeviceToken });
export const readSession = (home: string) => readPrivate(sessionPath(home), Session);
