import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { errorMessage } from './logger.js';
import { ownerEnv, runProcess } from './process.js';
import { windowsPrivateStorage } from './windows-storage.js';

export type KeychainKind = 'secret-service' | 'encrypted-file';

export interface Keychain {
  readonly kind: KeychainKind;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  list(): Promise<string[]>;
}

export type SecretToolResult = { code: number; stdout: string; stderr: string };
export type SecretToolRunner = (args: string[], options: { input: string; timeoutMs: number }) => Promise<SecretToolResult>;

const PROBE_TIMEOUT_MS = 5_000;
// Long enough for a person to answer the desktop's prompt to unlock the keyring.
const CALL_TIMEOUT_MS = 60_000;
const CAPTURE_BYTES = 1_048_576;
// secret-tool drops a longer value but still exits with code 0.
export const SECRET_TOOL_MAX_BYTES = 8_191;
const PASSED_ON = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
const NAME = /^\w[\w.:-]*$/;

function assertName(name: string) {
  if (!NAME.test(name)) throw new Error(`${JSON.stringify(name)} is not a valid secret name: use letters, digits and _ . : -`);
}

export function secretToolRunner(home: string): SecretToolRunner {
  return async (args, { input, timeoutMs }) => {
    const passedOn = Object.fromEntries(PASSED_ON.map((name) => [name, process.env[name]]));
    const { outcome, stdout, stderr } = await runProcess({
      file: 'secret-tool',
      args,
      cwd: '/',
      env: { ...passedOn, ...ownerEnv(home, 'keychain') },
      inputFd: 0,
      feed: (stdin) => void stdin.end(input),
      timeoutMs,
      captureBytes: CAPTURE_BYTES,
      signal: new AbortController().signal,
    });
    if (outcome.kind === 'timed_out') throw new Error(`secret-tool ${args[0]} did not finish in ${timeoutMs / 1000} seconds; the keyring may be locked`);
    if (outcome.kind === 'killed') throw new Error(`secret-tool ${args[0]} was stopped by ${outcome.signal}`);
    return { code: outcome.code, stdout: stdout.bytes.toString(), stderr: stderr.bytes.toString() };
  };
}

export class SecretServiceKeychain implements Keychain {
  readonly kind = 'secret-service';
  readonly #scope: string[];
  readonly #run: SecretToolRunner;
  readonly #beforeSet: () => void;

  constructor(home: string, run = secretToolRunner(home), beforeSet = () => {}) {
    this.#scope = ['application', 'agentd', 'home', home];
    this.#run = run;
    this.#beforeSet = beforeSet;
  }

  async problem(): Promise<string | null> {
    try {
      await this.#lookup('availability-check', PROBE_TIMEOUT_MS);
      // A headless keyring can answer a lookup but have no collection to store in.
      const marker = [...this.#scope, 'check', 'store'];
      await this.#store('agentd availability check', marker, 'ok');
      await this.#clear(marker);
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  async get(name: string): Promise<string | null> {
    assertName(name);
    return this.#lookup(name, CALL_TIMEOUT_MS);
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    if (Buffer.byteLength(value) > SECRET_TOOL_MAX_BYTES) throw new Error(`secret ${name} is longer than ${SECRET_TOOL_MAX_BYTES} bytes, the most secret-tool can store`);
    this.#beforeSet();
    await this.#store(`agentd ${name}`, [...this.#scope, 'name', name], value);
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    await this.#clear([...this.#scope, 'name', name]);
  }

  async list(): Promise<string[]> {
    // secret-tool writes attributes to stderr and secret values to stdout, so a value cannot pass for a name.
    const { code, stderr } = await this.#call(['search', '--all', ...this.#scope]);
    if (code !== 0) throw failure('search', code, stderr);
    return [...stderr.matchAll(/^attribute\.name = (.+)$/gm)].map((match) => match[1] ?? '').sort();
  }

  async #lookup(name: string, timeoutMs: number): Promise<string | null> {
    const { code, stdout, stderr } = await this.#call(['lookup', ...this.#scope, 'name', name], '', timeoutMs);
    if (code === 0) return stdout;
    if (isMissing(code, stderr)) return null;
    throw failure('lookup', code, stderr);
  }

  async #store(label: string, attributes: string[], value: string) {
    const { code, stderr } = await this.#call(['store', `--label=${label}`, ...attributes], value);
    if (code !== 0 || stderr !== '') throw failure('store', code, stderr);
  }

  async #clear(attributes: string[]) {
    const { code, stderr } = await this.#call(['clear', ...attributes]);
    if (code !== 0 && !isMissing(code, stderr)) throw failure('clear', code, stderr);
  }

  #call(args: string[], input = '', timeoutMs = CALL_TIMEOUT_MS): Promise<SecretToolResult> {
    return this.#run(args, { input, timeoutMs });
  }
}

const isMissing = (code: number, stderr: string) => code === 1 && stderr.trim() === '';
const failure = (action: string, code: number, stderr: string) => new Error(`secret-tool ${action} failed: ${stderr.trim() || `exit code ${code}`}`);

const CIPHER = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const CONTEXT = Buffer.from('agentd-keychain-v1');
const Envelope = z.object({ version: z.literal(1), iv: z.base64(), tag: z.base64(), data: z.base64() });
const Entries = z.array(z.tuple([z.string(), z.string()]));

export class EncryptedFileKeychain implements Keychain {
  readonly kind = 'encrypted-file';
  readonly #directory: string;
  readonly #keyPath: string;
  readonly #storePath: string;

  constructor(home: string) {
    this.#directory = join(home, 'keychain');
    this.#keyPath = join(this.#directory, 'key');
    this.#storePath = join(this.#directory, 'secrets.enc');
  }

  get inUse(): boolean {
    return existsSync(this.#storePath);
  }

  async get(name: string): Promise<string | null> {
    assertName(name);
    return this.#read().entries.get(name) ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    const { entries, key } = this.#read();
    this.#write(entries.set(name, value), key);
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    const { entries, key } = this.#read();
    if (entries.delete(name)) this.#write(entries, key);
  }

  async list(): Promise<string[]> {
    return [...this.#read().entries.keys()].sort();
  }

  #read(): { entries: Map<string, string>; key?: Buffer } {
    if (!existsSync(this.#storePath)) return { entries: new Map() };
    if (process.platform !== 'win32') {
      assertPrivate(this.#directory, '700');
      assertPrivate(this.#storePath, '600');
    }
    if (!existsSync(this.#keyPath)) throw new Error(`cannot read ${this.#storePath}: its key ${this.#keyPath} is missing`);
    const key = this.#key(true);
    try {
      const { iv, tag, data } = Envelope.parse(JSON.parse(readFileSync(this.#storePath, 'utf8')));
      const decipher = createDecipheriv(CIPHER, key, Buffer.from(iv, 'base64'), { authTagLength: TAG_BYTES });
      decipher.setAAD(CONTEXT).setAuthTag(Buffer.from(tag, 'base64'));
      const plain = Buffer.concat([decipher.update(data, 'base64'), decipher.final()]);
      return { entries: new Map(Entries.parse(JSON.parse(plain.toString()))), key };
    } catch {
      throw new Error(`cannot decrypt ${this.#storePath}: the file was changed or ${this.#keyPath} is not its key`);
    }
  }

  #write(entries: Map<string, string>, openedKey?: Buffer) {
    const created = mkdirSync(this.#directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') assertPrivate(this.#directory, '700');
    const key = process.platform === 'win32' && openedKey ? openedKey : existsSync(this.#keyPath) ? this.#key() : this.#createKey(created !== undefined);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES }).setAAD(CONTEXT);
    const data = Buffer.concat([cipher.update(JSON.stringify([...entries])), cipher.final()]);
    const envelope = { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
    this.#publish(`${JSON.stringify(envelope)}\n`, (draft) => renameSync(draft, this.#storePath));
  }

  #createKey(createdDirectory: boolean): Buffer {
    const key = randomBytes(KEY_BYTES);
    let published = false;
    this.#publish(process.platform === 'win32' ? windowsPrivateStorage([this.#directory], { action: 'protect', key, secure: createdDirectory }) : key, (draft) => {
      try {
        linkSync(draft, this.#keyPath);
        published = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    });
    return published && process.platform === 'win32' ? key : this.#key();
  }

  #key(readingStore = false): Buffer {
    let key: Buffer;
    if (process.platform === 'win32') {
      const paths = [this.#directory];
      if (readingStore) paths.push(this.#storePath);
      key = windowsPrivateStorage(paths, { action: 'unprotect', keyPath: this.#keyPath });
    } else {
      assertPrivate(this.#keyPath, '600');
      key = readFileSync(this.#keyPath);
    }
    if (key.length !== KEY_BYTES) throw new Error(`${this.#keyPath} is not a ${KEY_BYTES}-byte key`);
    return key;
  }

  #publish(content: string | Buffer, moveIntoPlace: (draft: string) => void) {
    const draft = join(this.#directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(draft, content, { mode: 0o600, flag: 'wx', flush: true });
      moveIntoPlace(draft);
    } finally {
      rmSync(draft, { force: true });
    }
    // Windows cannot open directories for fsync.
    if (process.platform === 'win32') return;
    const directory = openSync(this.#directory, 'r');
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }
}

function assertPrivate(path: string, mode: '600' | '700') {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is open to other users; run: chmod ${mode} ${shellQuote(path)}`);
}

const shellQuote = (text: string) => `'${text.replaceAll("'", String.raw`'\''`)}'`;

export type KeychainOptions = { home: string; backend?: KeychainKind; run?: SecretToolRunner };

export async function openKeychain({ home, backend, run }: KeychainOptions): Promise<Keychain> {
  const encryptedFile = new EncryptedFileKeychain(home);
  // Secrets in one backend are invisible in the other, so a home stays with the backend that has its secrets.
  if (backend === 'encrypted-file' || (backend === undefined && encryptedFile.inUse)) return encryptedFile;
  const directory = join(home, 'keychain');
  const marker = join(directory, 'uses-secret-service');
  if (process.platform === 'win32' && !run) {
    if (backend === 'secret-service' || existsSync(marker)) throw new Error('Secret Service is unavailable on Windows');
    return encryptedFile;
  }
  const secretService = new SecretServiceKeychain(home, run, () => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(marker, '', { mode: 0o600, flush: true });
  });
  if (backend === 'secret-service') return secretService;
  const problem = await secretService.problem();
  if (problem === null) return secretService;
  if (existsSync(marker)) throw new Error(`the saved secrets are in the Secret Service, which is not available: ${problem}`);
  return encryptedFile;
}

/** Every part of the daemon uses one keychain. If each one opened its own, they could choose different backends, and a restart finds the secrets of one backend only. */
export function sharedKeychain(options: KeychainOptions): () => Promise<Keychain> {
  let opened: Promise<Keychain> | null = null;
  return async () => {
    opened ??= openKeychain(options);
    try {
      return await opened;
    } catch (error) {
      opened = null;
      throw error;
    }
  };
}
