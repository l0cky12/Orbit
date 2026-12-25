import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError } from './errors.ts';
import type { Account, Store } from './store.ts';

const SESSION_MS = 90 * 24 * 60 * 60 * 1000;
const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_BYTES = 32;
const derive = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFKC'), salt, KEY_BYTES, COST);
  return `${salt.toString('base64')}.${key.toString('base64')}`;
}

async function isPassword(password: string, hash: string): Promise<boolean> {
  const [salt = '', key = ''] = hash.split('.');
  const wanted = Buffer.from(key, 'base64');
  return timingSafeEqual(await derive(password.normalize('NFKC'), Buffer.from(salt, 'base64'), wanted.length, COST), wanted);
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export class Accounts {
  readonly #store: Store;
  readonly #nobody = hashPassword(randomBytes(16).toString('hex'));

  constructor(store: Store) {
    this.#store = store;
  }

  async signUp(email: string, password: string): Promise<{ token: string }> {
    const account = this.#store.addAccount(email, await hashPassword(password));
    if (!account) throw new ApiError(409, 'email_taken', 'There is already an account with this email address.');
    return this.#open(account);
  }

  async signIn(email: string, password: string): Promise<{ token: string }> {
    const account = this.#store.accountByEmail(email);
    const matches = await isPassword(password, account?.passwordHash ?? (await this.#nobody));
    if (!account || !matches) throw new ApiError(400, 'wrong_credentials', 'The email address or the password is wrong.');
    return this.#open(account);
  }

  signOut(token: string): void {
    this.#store.removeSession(hashToken(token));
  }

  of(token: string): Account | null {
    return this.#store.accountBySession(hashToken(token));
  }

  #open(account: Account): { token: string } {
    const token = `ocs_${randomBytes(32).toString('base64url')}`;
    this.#store.addSession(hashToken(token), account.id, Date.now() + SESSION_MS);
    return { token };
  }
}
