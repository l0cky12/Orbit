import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import type { Writable } from 'node:stream';
import { ownerEnv, runProcess, type CommandResult } from './process.js';

const CAPTURE_BYTES = 16 * 1_048_576;
const PASSED_ON = /^(HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|CLAUDE_CONFIG_DIR|CODEX_HOME|GROK_HOME|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS|CODEX_CA_CERTIFICATE|(HTTPS?|ALL|NO)_PROXY)$/i;

type RunOptions = { env?: Record<string, string>; feed?: (input: Writable) => void; onOutput?: (chunk: Buffer) => void; timeoutMs: number; signal: AbortSignal };

const usualFolders = () => [
  ...(process.env.PATH ?? '').split(delimiter),
  ...['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', '.grok/bin', '.opencode/bin'].map((folder) => join(homedir(), folder)),
  dirname(process.execPath),
  ...['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'],
];

export function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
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

  find(program: string): string | null {
    return this.#folders.map((folder) => join(folder, program)).find(isProgram) ?? null;
  }

  async run(program: string, args: string[], { env: added = {}, feed = (input) => void input.end(), ...options }: RunOptions): Promise<CommandResult> {
    const file = this.find(program);
    if (file === null) throw new Error(`cannot find ${program}: install it, or add its folder to the PATH of the daemon`);
    const passedOn = Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name)));
    const env = { ...passedOn, PATH: this.#folders.join(delimiter), BROWSER: 'true', ...added, ...ownerEnv(this.#home, 'cli') };
    return runProcess({ file, args, cwd: this.#directory, env, inputFd: 0, feed, captureBytes: CAPTURE_BYTES, ...options });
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
