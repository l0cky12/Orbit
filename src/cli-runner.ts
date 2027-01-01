import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import { ownerEnv, runProcess, type CommandResult } from './process.js';
import { cliPackage } from './providers.js';

const CAPTURE_BYTES = 16 * 1_048_576;
const PASSED_ON = /^(HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|CLAUDE_CONFIG_DIR|CODEX_HOME|GROK_HOME|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS|CODEX_CA_CERTIFICATE|(HTTPS?|ALL|NO)_PROXY)$/i;

/** `script` is JavaScript that runs instead of the program, on the Node that runs agentd. */
type RunOptions = { cleanEnv?: boolean; script?: string | undefined; env?: Record<string, string>; feed?: (input: Writable) => void; onOutput?: (chunk: Buffer, from: 'stdout' | 'stderr') => void; timeoutMs: number; signal: AbortSignal };

const usualFolders = () => [
  ...(process.env.PATH ?? '').split(delimiter),
  ...['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', '.grok/bin', '.opencode/bin'].map((folder) => join(homedir(), folder)),
  dirname(process.execPath),
  ...(process.platform === 'win32' ? [join(homedir(), '.local')] : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin']),
];

export function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function npmEntry(folder: string, program: string, spec: string): string | null {
  const root = join(folder, 'node_modules', spec.replace(/@[^/]+$/, ''));
  try {
    const { bin } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { bin?: string | Record<string, string> };
    const entry = typeof bin === 'string' ? bin : bin?.[program];
    if (!entry) return null;
    const file = resolve(root, entry);
    const path = relative(root, file);
    if (isAbsolute(path) || path.startsWith('..') || !/\.(?:[cm]?js|exe)$/i.test(file)) return null;
    return isProgram(file) ? file : null;
  } catch {
    return null;
  }
}

export class CliRunner {
  readonly #home: string;
  readonly #directory: string;
  readonly #folders: string[];
  readonly #closing = new AbortController();
  readonly #running = new Set<Promise<CommandResult>>();

  constructor(home: string, folders = usualFolders()) {
    this.#home = home;
    this.#directory = join(home, 'cli');
    this.#folders = [...new Set(folders)].filter(isAbsolute);
    rmSync(this.#directory, { recursive: true, force: true });
    mkdirSync(this.#directory, { mode: 0o700 });
  }

  find(name: string): string | null {
    if (process.platform !== 'win32') return this.#folders.map((folder) => join(folder, name)).find(isProgram) ?? null;
    const spec = cliPackage(name) ?? name;
    for (const folder of this.#folders) {
      const file = join(folder, name + '.exe');
      if (isProgram(file)) return file;
      const entry = npmEntry(folder, name, spec);
      if (entry) return entry;
    }
    return null;
  }

  async run(program: string, args: string[], { cleanEnv = false, script, env: added = {}, feed = (input) => void input.end(), ...options }: RunOptions): Promise<CommandResult> {
    this.#closing.signal.throwIfAborted();
    const file = script ?? this.find(program);
    if (file === null) throw new Error(`cannot find ${program}: install it, or add its folder to the PATH of the daemon`);
    const passedOn = cleanEnv ? {} : Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name)));
    if (process.platform === 'win32') passedOn.USERPROFILE = added.HOME ?? homedir();
    const env: Record<string, string> = { ...passedOn, PATH: this.#folders.join(delimiter), BROWSER: 'true', ...added, ...ownerEnv(this.#home, 'cli') };
    const command = script || (process.platform === 'win32' && extname(file).toLowerCase() !== '.exe') ? { file: process.execPath, args: [file, ...args] } : { file, args };
    const signal = AbortSignal.any([options.signal, this.#closing.signal]);
    const running = runProcess({ ...command, cwd: this.#directory, env, inputFd: 0, feed, captureBytes: CAPTURE_BYTES, ...options, signal });
    this.#running.add(running);
    try {
      return await running;
    } finally {
      this.#running.delete(running);
    }
  }

  /** Prepared editors and those that already answered can still hold the working directory open on Windows. */
  async close(): Promise<void> {
    this.#closing.abort();
    await Promise.allSettled(this.#running);
    try {
      rmSync(this.#directory, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The rest of the stop must still run.
    }
  }

  async withFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
    this.#closing.signal.throwIfAborted();
    const folder = mkdtempSync(join(this.#directory, 'call-'));
    try {
      return await use(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
