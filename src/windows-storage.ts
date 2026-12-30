import { spawn, spawnSync } from 'node:child_process';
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

export function windowsPrivateStorage(paths: string[], request: StorageRequest): Buffer {
  const payload = {
    paths: paths.map((path) => resolve(path)),
    action: request.action,
    destination: request.action === 'publishBackup' ? resolve(request.destination) : undefined,
    secure: request.action === 'protect' && request.secure,
    key: request.action === 'protect' ? request.key.toString('base64') : undefined,
    keyPath: request.action === 'unprotect' ? resolve(request.keyPath) : undefined,
  };
  const { status, stdout, stderr, error } = spawnSync(windowsHelper, { input: JSON.stringify(payload), windowsHide: true, timeout: 10_000 });
  if (error && 'code' in error && error.code === 'ENOENT') throw new Error('Skydocked private storage is missing. Reinstall Skydocked or run npm run build.');
  if (status === 2) {
    const problem = `${paths.join(', ')} is open to other users, has a different owner or is a link`;
    if (request.action !== 'unprotect') throw new Error(problem);
    const directory = dirname(resolve(request.keyPath));
    throw new Error(`${problem}. To restrict your own keychain in PowerShell, run: & ${powershellQuote(windowsHelper)} repair-keychain ${powershellQuote(directory)}`);
  }
  if (status !== 0) throw new Error(`Windows private storage failed to ${request.action} ${paths.join(', ')}: ${stderr.toString().trim() || errorMessage(error)}`);
  return stdout;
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
