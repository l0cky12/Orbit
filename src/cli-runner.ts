import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import type { CliTool } from './cli-provider.js';
import { ownerEnv, runProcess, type CommandResult } from './process.js';

const CAPTURE_BYTES = 16 * 1_048_576;
const PASSED_ON = /^(HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|CLAUDE_CONFIG_DIR|CODEX_HOME|GROK_HOME|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS|CODEX_CA_CERTIFICATE|(HTTPS?|ALL|NO)_PROXY)$/i;

type RunOptions = { env?: Record<string, string>; feed?: (input: Writable) => void; onOutput?: (chunk: Buffer) => void; timeoutMs: number; signal: AbortSignal };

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

type Program = string | Pick<CliTool, 'program' | 'package'>;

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

  constructor(home: string, folders = usualFolders()) {
    this.#home = home;
    this.#directory = join(home, 'cli');
    this.#folders = [...new Set(folders)].filter(isAbsolute);
    rmSync(this.#directory, { recursive: true, force: true });
    mkdirSync(this.#directory, { mode: 0o700 });
  }

  find(target: Program): string | null {
    const name = typeof target === 'string' ? target : target.program;
    if (process.platform !== 'win32') return this.#folders.map((folder) => join(folder, name)).find(isProgram) ?? null;
    const spec = typeof target === 'string' ? target : target.package;
    for (const folder of this.#folders) {
      const file = join(folder, name + '.exe');
      if (isProgram(file)) return file;
      const entry = npmEntry(folder, name, spec);
      if (entry) return entry;
    }
    return null;
  }

  async run(target: Program, args: string[], { env: added = {}, feed = (input) => void input.end(), ...options }: RunOptions): Promise<CommandResult> {
    const program = typeof target === 'string' ? target : target.program;
    const file = this.find(target);
    if (file === null) throw new Error(`cannot find ${program}: install it, or add its folder to the PATH of the daemon`);
    const passedOn = Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name)));
    if (process.platform === 'win32') passedOn.USERPROFILE = added.HOME ?? homedir();
    const env = { ...passedOn, PATH: this.#folders.join(delimiter), BROWSER: 'true', ...added, ...ownerEnv(this.#home, 'cli') };
    const command = process.platform === 'win32' && extname(file).toLowerCase() !== '.exe' ? { file: process.execPath, args: [file, ...args] } : { file, args };
    return runProcess({ ...command, cwd: this.#directory, env, inputFd: 0, feed, captureBytes: CAPTURE_BYTES, ...options });
  }

  async withFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
    const folder = mkdtempSync(join(this.#directory, 'call-'));
    try {
      return await use(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
