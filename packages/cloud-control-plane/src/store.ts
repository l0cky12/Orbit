import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import { PLAN_IDS, type Subscription } from './plans.ts';

const BoxStatus = z.enum(['provisioning', 'restarting', 'running', 'stopping', 'suspended', 'failed', 'deleting']);
export type BoxStatus = z.infer<typeof BoxStatus>;

const Account = z
  .object({ id: z.string(), email: z.string(), password_hash: z.string(), stripe_customer_id: z.string().nullable() })
  .transform((row) => ({ id: row.id, email: row.email, passwordHash: row.password_hash, stripeCustomerId: row.stripe_customer_id }));
export type Account = z.infer<typeof Account>;

const Box = z
  .object({ id: z.string(), account_id: z.string(), name: z.string(), status: BoxStatus, url: z.string().nullable(), server: z.string().nullable(), created_at: z.number(), home: z.union([z.literal(0), z.literal(1)]) })
  .transform((row) => ({ id: row.id, accountId: row.account_id, name: row.name, status: row.status, url: row.url, server: row.server, createdAt: row.created_at, home: row.home === 1 }));
export type Box = z.infer<typeof Box>;

const SubscriptionRow = z
  .object({ id: z.string(), plan: z.enum(PLAN_IDS).nullable(), status: z.string(), ends_at: z.number().nullable() })
  .transform((row): Subscription => ({ id: row.id, plan: row.plan, status: row.status, endsAt: row.ends_at }));

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    stripe_customer_id TEXT UNIQUE,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    plan TEXT,
    status TEXT NOT NULL,
    ends_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS subscriptions_by_account ON subscriptions(account_id);
  CREATE TABLE IF NOT EXISTS boxes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    host TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    url TEXT,
    server TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS boxes_by_account ON boxes(account_id);
`;

/**
 * Added after the first release, so a database that is already there gets it too.
 * The index is what makes a second Home box of the same account impossible, whatever the code does.
 */
const HOME_COLUMN = 'ALTER TABLE boxes ADD COLUMN home INTEGER NOT NULL DEFAULT 0 CHECK (home IN (0, 1))';
const HOME_INDEX = 'CREATE UNIQUE INDEX IF NOT EXISTS boxes_one_home ON boxes(account_id) WHERE home = 1';

export class Store {
  readonly #db: DatabaseSync;
  readonly #host: string;

  constructor(path: string, host: string) {
    this.#host = host;
    this.#db = new DatabaseSync(path);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.#db.exec(SCHEMA);
    this.#atOnce(() => {
      if (!this.#all('PRAGMA table_info(sessions)').some(({ name }) => name === 'renew_until')) this.#db.exec('ALTER TABLE sessions ADD COLUMN renew_until INTEGER');
      if (!this.#all('PRAGMA table_info(boxes)').some(({ name }) => name === 'home')) this.#db.exec(HOME_COLUMN);
      this.#db.exec(HOME_INDEX);
    });
    const other = this.#get('SELECT host FROM boxes WHERE host <> ? LIMIT 1', host);
    if (!other) return;
    this.#db.close();
    throw new Error(`BOX_PROVIDER is ${host}, but there are boxes on ${String(other.host)}. They would stay there and cost money.`);
  }

  close(): void {
    this.#db.close();
  }

  #get(sql: string, ...values: SQLInputValue[]) {
    return this.#db.prepare(sql).get(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]) {
    return this.#db.prepare(sql).all(...values);
  }

  #run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...values).changes);
  }

  #atOnce<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  addAccount(email: string, passwordHash: string): Account | null {
    const id = randomUUID();
    const added = this.#run('INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', id, email, passwordHash, Date.now());
    return added ? { id, email, passwordHash, stripeCustomerId: null } : null;
  }

  account(id: string): Account | null {
    return Account.nullable().parse(this.#get('SELECT * FROM accounts WHERE id = ?', id) ?? null);
  }

  accountByEmail(email: string): Account | null {
    return Account.nullable().parse(this.#get('SELECT * FROM accounts WHERE email = ?', email) ?? null);
  }

  accountByCustomer(customerId: string): Account | null {
    return Account.nullable().parse(this.#get('SELECT * FROM accounts WHERE stripe_customer_id = ?', customerId) ?? null);
  }

  customers(): { accountId: string; customerId: string }[] {
    const rows = this.#all('SELECT id AS accountId, stripe_customer_id AS customerId FROM accounts WHERE stripe_customer_id IS NOT NULL');
    return z.array(z.object({ accountId: z.string(), customerId: z.string() })).parse(rows);
  }

  setCustomer(accountId: string, customerId: string): void {
    this.#run('UPDATE accounts SET stripe_customer_id = ? WHERE id = ?', customerId, accountId);
  }

  addSession(tokenHash: string, accountId: string, expiresAt: number, renewUntil: number | null = null): void {
    this.#run('DELETE FROM sessions WHERE expires_at <= ?', Date.now());
    this.#run('INSERT INTO sessions (token_hash, account_id, expires_at, renew_until) VALUES (?, ?, ?, ?)', tokenHash, accountId, expiresAt, renewUntil);
  }

  accountBySession(tokenHash: string, idleMs?: number): Account | null {
    const now = Date.now();
    const row = this.#get('SELECT accounts.*, expires_at, renew_until FROM sessions JOIN accounts ON accounts.id = account_id WHERE token_hash = ? AND expires_at > ?', tokenHash, now);
    if (!row) return null;
    // A device may check for changes every 15 seconds. Extend at most once an hour, never past the original deadline.
    if (idleMs && typeof row.renew_until === 'number') {
      const next = Math.min(now + idleMs, row.renew_until);
      if (next - Number(row.expires_at) >= 3_600_000) {
        this.#run('UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ? AND expires_at < ?', next, tokenHash, now, next);
      }
    }
    return Account.parse(row);
  }

  removeSession(tokenHash: string): void {
    this.#run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }

  subscriptions(accountId: string): Subscription[] {
    return z.array(SubscriptionRow).parse(this.#all('SELECT * FROM subscriptions WHERE account_id = ?', accountId));
  }

  replaceSubscriptions(accountId: string, subscriptions: readonly Subscription[]): void {
    this.#atOnce(() => {
      this.#run('DELETE FROM subscriptions WHERE account_id = ?', accountId);
      for (const { id, plan, status, endsAt } of subscriptions) {
        this.#run('INSERT INTO subscriptions (id, account_id, plan, status, ends_at) VALUES (?, ?, ?, ?, ?)', id, accountId, plan, status, endsAt);
      }
    });
  }

  addBoxWithin(quota: number, accountId: string, name: string): Box | null {
    return this.#atOnce(() => this.#addWithin(quota, accountId, name, false));
  }

  /** The one Home box of an account, made at most once. An account without room for it gets null, and no other box is taken. */
  addHomeWithin(quota: number, accountId: string, name: string): Box | null {
    return this.#atOnce(() => this.boxes(accountId).find(({ home }) => home) ?? this.#addWithin(quota, accountId, name, true));
  }

  #addWithin(quota: number, accountId: string, name: string, home: boolean): Box | null {
    if (this.boxes(accountId).length >= quota) return null;
    const box: Box = { id: randomUUID().replaceAll('-', '').slice(0, 20), accountId, name, status: 'provisioning', url: null, server: null, createdAt: Date.now(), home };
    this.#run('INSERT INTO boxes (id, account_id, host, name, status, created_at, home) VALUES (?, ?, ?, ?, ?, ?, ?)', box.id, accountId, this.#host, name, box.status, box.createdAt, home ? 1 : 0);
    return box;
  }

  boxes(accountId: string): Box[] {
    return z.array(Box).parse(this.#all('SELECT * FROM boxes WHERE account_id = ? ORDER BY seq', accountId));
  }

  accountsWithBoxes(): string[] {
    return this.#all('SELECT DISTINCT account_id FROM boxes').map((row) => z.string().parse(row.account_id));
  }

  setBox(id: string, status: BoxStatus): void {
    this.#run('UPDATE boxes SET status = ? WHERE id = ?', status, id);
  }

  settleBox(id: string, before: BoxStatus, after: BoxStatus, url: string | null = null): void {
    this.#run('UPDATE boxes SET status = CASE status WHEN ? THEN ? ELSE status END, url = coalesce(?, url) WHERE id = ?', before, after, url, id);
  }

  setServer(id: string, server: string): void {
    this.#run('UPDATE boxes SET server = ? WHERE id = ?', server, id);
  }

  removeBox(id: string): void {
    this.#run('DELETE FROM boxes WHERE id = ?', id);
  }
}
