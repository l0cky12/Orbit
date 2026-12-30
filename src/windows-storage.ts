import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync, writeSync } from 'node:fs';
import type { Socket } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { errorMessage } from './logger.js';

export const windowsHelper = fileURLToPath(new URL('../dist/orbit-storage.exe', import.meta.url));

type StorageRequest =
  | { action: 'secure' | 'check' | 'secureFiles' }
  | { action: 'publishBackup'; destination: string }
  | { action: 'protect'; key: Buffer; secure: boolean }
  | { action: 'unprotect'; keyPath: string };

const powershellQuote = (path: string) => `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

const HELPER_STARTS_WITHIN_MS = 10_000;
const pause = new Int32Array(new SharedArrayBuffer(4));
type StorageReply = { output?: string; error?: string; notPrivate?: boolean };

/**
 * One helper process that answers every storage request, because Windows can take 150 ms to start a process for each.
 * A request blocks this thread, so callers can check a path right before they use it.
 */
class StorageHelper {
  readonly #pipe = `\\\\.\\pipe\\agentd-storage-${randomUUID()}`;
  /** The pipe has a name that every program can see. Only this process and the helper know this, so nothing else can answer in its place. */
  readonly #secret = randomUUID();
  readonly #child = spawn(windowsHelper, ['serve', this.#pipe.slice('\\\\.\\pipe\\'.length)], { cwd: dirname(windowsHelper), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  #connection: number | undefined;

  constructor() {
    this.#child.on('error', () => {});
    this.#child.unref();
    this.#child.stdin.on('error', () => {});
    this.#child.stdin.write(`${this.#secret}\n`);
    (this.#child.stdin as Socket).unref();
  }

  send(request: object): void {
    writeSync((this.#connection ??= this.#connect()), `${JSON.stringify(request)}\n`);
  }

  receive(): StorageReply {
    if (this.#connection === undefined) throw new Error('nothing was sent to the storage helper');
    return JSON.parse(this.#line(this.#connection)) as StorageReply;
  }

  close(): void {
    this.#child.kill();
    if (this.#connection !== undefined) closeSync(this.#connection);
  }

  #line(connection: number): string {
    const parts: Buffer[] = [];
    while (parts.at(-1)?.at(-1) !== 0x0a) {
      const part = Buffer.alloc(4096);
      const length = readSync(connection, part);
      if (length === 0) throw new Error('the storage helper stopped');
      parts.push(part.subarray(0, length));
    }
    return Buffer.concat(parts).toString();
  }

  #connect(): number {
    const connection = this.#open();
    try {
      if (this.#line(connection).trim() !== this.#secret) throw new Error('another program answered in place of the storage helper');
      return connection;
    } catch (error) {
      closeSync(connection);
      throw error;
    }
  }

  #open(): number {
    const { pid } = this.#child;
    if (pid === undefined) throw new Error('Skydocked private storage is missing. Reinstall Skydocked or run npm run build.');
    const end = Date.now() + HELPER_STARTS_WITHIN_MS;
    for (;;) {
      try {
        return openSync(this.#pipe, 'r+');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT') || Date.now() > end) throw error;
        Atomics.wait(pause, 0, 0, 1);
      }
    }
  }
}

let storageHelper: StorageHelper | undefined;

/** Starts the helper without waiting for it. The first request waits for what is left. */
export function startWindowsStorage(): StorageHelper {
  return (storageHelper ??= new StorageHelper());
}

function stopStorage(): void {
  storageHelper?.close();
  storageHelper = undefined;
}

function askStorage(request: object): StorageReply {
  try {
    try {
      startWindowsStorage().send(request);
    } catch {
      // The helper can die while nobody asks. It did not get this request, so another one can.
      stopStorage();
      startWindowsStorage().send(request);
    }
    return startWindowsStorage().receive();
  } catch (error) {
    stopStorage();
    return { error: errorMessage(error) };
  }
}

export function windowsPrivateStorage(paths: string[], request: StorageRequest): Buffer {
  const payload = {
    paths: paths.map((path) => resolve(path)),
    action: request.action,
    destination: request.action === 'publishBackup' ? resolve(request.destination) : undefined,
    secure: request.action === 'protect' && request.secure,
    key: request.action === 'protect' ? request.key.toString('base64') : undefined,
    keyPath: request.action === 'unprotect' ? resolve(request.keyPath) : undefined,
  };
  const reply = askStorage(payload);
  if (reply.notPrivate) {
    const problem = `${paths.join(', ')} is open to other users, has a different owner or is a link`;
    if (request.action !== 'unprotect') throw new Error(problem);
    const directory = dirname(resolve(request.keyPath));
    throw new Error(`${problem}. To restrict your own keychain in PowerShell, run: & ${powershellQuote(windowsHelper)} repair-keychain ${powershellQuote(directory)}`);
  }
  if (reply.error !== undefined) throw new Error(`Windows private storage failed to ${request.action} ${paths.join(', ')}: ${reply.error}`);
  return Buffer.from(reply.output ?? '', 'base64');
}

type FileRequest =
  | { op: 'names'; path: string; limit: number }
  | { op: 'metadata' | 'identity' | 'remove' | 'removeFile'; path: string }
  | { op: 'writeBytes'; path: string; content: Buffer };
const FileReply = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  entries: z.array(z.object({ name: z.string(), kind: z.enum(['file', 'folder', 'other']) })).optional(),
  regular: z.boolean(),
  size: z.number(),
  modifiedAt: z.number(),
  volume: z.string().optional(),
  index: z.string().optional(),
});
type FileReply = z.infer<typeof FileReply>;

/** Runs file operations that no link can redirect. The helper answers in order, and lives as long as this process. */
class FileHelper {
  readonly #child = spawn(windowsHelper, ['files-v2'], { cwd: dirname(windowsHelper), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  readonly #waiting: { resolve(reply: FileReply): void; reject(error: Error): void }[] = [];
  failure: Error | null = null;

  constructor() {
    this.#child.on('error', (error) => this.#fail(error));
    this.#child.on('close', () => this.#fail(new Error('the Windows file helper stopped')));
    this.#child.stdin.on('error', (error) => this.#fail(error));
    const replies = createInterface({ input: this.#child.stdout });
    replies.on('error', (error) => this.#fail(error));
    replies.on('line', (line) => {
      if (this.failure) return;
      let reply: FileReply;
      try {
        reply = FileReply.parse(JSON.parse(line));
      } catch {
        return this.#fail(new Error('invalid reply from the Windows file helper'));
      }
      this.#waiting.shift()?.resolve(reply);
      if (this.#waiting.length === 0) this.#hold('unref');
    });
    this.#hold('unref');
  }

  async ask(root: string, request: FileRequest): Promise<FileReply> {
    return new Promise((resolve, reject) => {
      this.#hold('ref');
      this.#waiting.push({ resolve, reject });
      // Queue both parts together so another request can never split a header from its bytes.
      const header = request.op === 'writeBytes' ? { op: request.op, path: request.path, length: request.content.length } : request;
      this.#child.stdin.write(`${JSON.stringify({ root, ...header })}\n`);
      if (request.op === 'writeBytes') this.#child.stdin.write(request.content);
    });
  }

  #hold(how: 'ref' | 'unref') {
    for (const handle of [this.#child, this.#child.stdin, this.#child.stdout] as { ref?(): void; unref?(): void }[]) handle[how]?.();
  }

  #fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const { reject } of this.#waiting.splice(0)) reject(this.failure);
    this.#child.kill();
    this.#hold('unref');
  }
}

let fileHelper: FileHelper | undefined;

export async function windowsFiles(root: string, request: FileRequest): Promise<FileReply> {
  if (!fileHelper || fileHelper.failure) fileHelper = new FileHelper();
  const reply = await fileHelper.ask(root, request);
  if (reply.code === undefined) return reply;
  if (reply.code === 'OUTSIDE') throw Object.assign(new Error(`${request.path} is outside the workspace`), { code: 'ELOOP' });
  if (reply.code === 'NOT_REGULAR') throw new Error(`${request.path} is not a regular file`);
  throw Object.assign(new Error(`${reply.code}: ${reply.message ?? request.op}, '${join(root, request.path)}'`), { code: reply.code });
}
