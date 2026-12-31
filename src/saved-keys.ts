import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ApiKeyValue } from './api-keys.js';
import { ACCOUNTS_KEY, readSecretsFile, writePrivateJson, writeSecretsFile } from './config.js';
import type { Keychain } from './keychain.js';
import { errorMessage, type Logger } from './logger.js';
import type { Secrets } from './secrets.js';
import { KEY_BYTES, seal, Sealed, unseal } from './vault/seal.js';

const FILE = 'provider-keys.enc';
const KEY_NAME = 'provider-keys-key';
const CONTEXT = 'agentd-provider-keys-v1';
const KeysFile = z.object({ version: z.literal(1), sealed: Sealed });
const Contents = z.array(z.tuple([z.string(), z.string()]));
const PlainAccounts = z.array(z.looseObject({ id: z.string(), value: ApiKeyValue.optional() })).default([]);

export type SavedKey = { value: string; source: typeof FILE | 'secrets.json' };

export class KeysLocked extends Error {
  constructor(message = 'The saved API keys are locked. Unlock the keyring of this computer and try again.', options?: ErrorOptions) {
    super(message, options);
  }
}

export const accountKeyName = (id: string) => 'PROVIDER_' + id.replaceAll('-', '_');

/** A key that is not encrypted yet stays beside its account. */
export function writeAccounts(home: string, accounts: { id: string }[]): void {
  const file = readSecretsFile(home);
  const values = new Map(PlainAccounts.parse(file[ACCOUNTS_KEY]).map(({ id, value }) => [id, value]));
  writeSecretsFile(home, { ...file, [ACCOUNTS_KEY]: accounts.map((account) => ({ ...account, value: values.get(account.id) })) });
}

/**
 * Keeps the API keys of model and speech providers in one encrypted file, and its key in the keychain. They are not in the Vault,
 * because a Bot can use what is there by name. Keys that `secrets.json` holds, from an older version or added by hand, move here at the start.
 */
export class SavedKeys {
  readonly #home: string;
  readonly #path: string;
  readonly #names: ReadonlySet<string>;
  readonly #openKeychain: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  #plain: Map<string, string>;
  #encrypted: ReadonlyMap<string, string> = new Map();
  #isLocked: boolean;
  #hasTriedToMove = false;
  #opening: Promise<Buffer> | null = null;
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(deps: { home: string; names: Iterable<string>; openKeychain: () => Promise<Keychain>; secrets: Secrets; logger: Logger }) {
    this.#home = deps.home;
    this.#path = join(deps.home, FILE);
    this.#names = new Set(deps.names);
    this.#openKeychain = deps.openKeychain;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
    this.#plain = this.#readPlain();
    this.#isLocked = existsSync(this.#path);
    this.#secrets.hideAll([...this.#plain]);
  }

  /** Turns wait for this, because agentd can keep a saved key out of a chat only after it has read it. Without a saved key, nothing opens the keychain. */
  ready = async (): Promise<void> => {
    if (!this.#isLocked && (this.#plain.size === 0 || this.#hasTriedToMove)) return;
    try {
      await this.#open();
    } catch (error) {
      if (this.#isLocked) throw error;
      if (!this.#hasTriedToMove) this.#reportPlain(error);
    }
  };

  get(name: string): SavedKey | undefined {
    const plain = this.#plain.get(name);
    if (plain !== undefined) return { value: plain, source: 'secrets.json' };
    if (this.#isLocked) {
      void this.ready().catch(() => {});
      throw new KeysLocked();
    }
    const value = this.#encrypted.get(name);
    return value === undefined ? undefined : { value, source: FILE };
  }

  set(name: string, value: string): Promise<void> {
    this.#secrets.hideAll([[name, value]]);
    return this.#change(async () => {
      this.#readPlain();
      const key = await this.#open();
      this.#write(key, new Map([...this.#encrypted, [name, value]]));
      this.#dropPlain([name]);
    });
  }

  delete(name: string): Promise<void> {
    return this.#change(async () => {
      this.#readPlain();
      if (this.#isLocked || this.#encrypted.has(name)) {
        const key = await this.#open();
        this.#write(key, new Map([...this.#encrypted].filter(([other]) => other !== name)));
      }
      this.#dropPlain([name]);
    });
  }

  #change(change: () => Promise<void>): Promise<void> {
    const done = this.#lastChange.then(change);
    this.#lastChange = done.catch(() => {});
    return done;
  }

  async #open(): Promise<Buffer> {
    this.#opening ??= this.#load();
    try {
      return await this.#opening;
    } catch (error) {
      this.#opening = null;
      throw error instanceof KeysLocked ? error : new KeysLocked(undefined, { cause: error });
    }
  }

  async #load(): Promise<Buffer> {
    const keychain = await this.#openKeychain();
    const saved = await keychain.get(KEY_NAME);
    if (saved === null && existsSync(this.#path)) {
      throw new KeysLocked(`The keychain of this computer no longer has the key of the saved API keys. Move ${this.#path} away, then add the API keys again.`);
    }
    const key = saved === null ? randomBytes(KEY_BYTES) : Buffer.from(saved, 'base64');
    if (saved === null) await keychain.set(KEY_NAME, key.toString('base64'));
    const encrypted = this.#read(key);
    this.#secrets.hideAll([...encrypted]);
    this.#encrypted = encrypted;
    this.#isLocked = false;
    try {
      this.#move(key);
    } catch (error) {
      this.#reportPlain(error);
    }
    return key;
  }

  /** The file wins, because it has a key only if a move did not finish or a person added the key later. */
  #move(key: Buffer): void {
    const plain = this.#readPlain();
    if (plain.size > 0) {
      this.#secrets.hideAll([...plain]);
      this.#write(key, new Map([...this.#encrypted, ...plain]));
      if (!isDeepStrictEqual(this.#read(key), this.#encrypted)) throw new Error(`${this.#path} does not give the same keys back`);
      this.#dropPlain([...plain.keys()]);
      this.#logger.info('moved API keys from secrets.json to the encrypted file', { moved: plain.size });
    }
    this.#plain.clear();
  }

  #reportPlain(error: unknown): void {
    this.#hasTriedToMove = true;
    const cause = error instanceof KeysLocked && error.cause !== undefined ? error.cause : error;
    this.#logger.error('some API keys stay in secrets.json without encryption', { error: errorMessage(cause) });
  }

  #read(key: Buffer): Map<string, string> {
    if (!existsSync(this.#path)) return new Map();
    try {
      const { sealed } = KeysFile.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
      return new Map(Contents.parse(JSON.parse(unseal(key, sealed, CONTEXT))));
    } catch {
      throw new KeysLocked(`Skydocked can't open ${this.#path}. The file is damaged, or it belongs to another keychain. Move it away, then add the API keys again.`);
    }
  }

  #write(key: Buffer, keys: ReadonlyMap<string, string>): void {
    const file: z.infer<typeof KeysFile> = { version: 1, sealed: seal(key, JSON.stringify([...keys]), CONTEXT) };
    writePrivateJson(this.#path, file);
    this.#encrypted = keys;
  }

  #readPlain(): Map<string, string> {
    const { [ACCOUNTS_KEY]: accounts, ...others } = readSecretsFile(this.#home);
    const named = Object.entries(others).flatMap(([name, value]) => (this.#names.has(name) && typeof value === 'string' ? [[name, value.trim()] as const] : []));
    const ofAccounts = PlainAccounts.parse(accounts).flatMap(({ id, value }) => (value ? [[accountKeyName(id), value] as const] : []));
    return new Map([...named, ...ofAccounts]);
  }

  #dropPlain(names: string[]): void {
    const plain = this.#readPlain();
    if (names.some((name) => plain.has(name))) {
      const { [ACCOUNTS_KEY]: accounts, ...others } = readSecretsFile(this.#home);
      const kept = Object.fromEntries(Object.entries(others).filter(([name]) => !names.includes(name)));
      const cleared = PlainAccounts.parse(accounts).map(({ value, ...account }) => (names.includes(accountKeyName(account.id)) ? account : { ...account, value }));
      writeSecretsFile(this.#home, { ...kept, ...(accounts !== undefined && { [ACCOUNTS_KEY]: cleared }) });
    }
    for (const name of names) this.#plain.delete(name);
  }
}
