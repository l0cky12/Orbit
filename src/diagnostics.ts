import { execFile } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { arch, homedir, platform, release } from 'node:os';
import { join } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { CONNECTORS_KEY, defaultHome, KEYS_FILE, readEndpoint, workspaceDirectory } from './config.js';
import { MIN_SECRET_LENGTH, Secrets } from './secrets.js';
import { windowsHelper } from './windows-storage.js';
import { hasJournal, logFolder, readJournal } from './journal.js';
import { cleanFields, cleanText, type CleanFields } from './log-fields.js';
import { ownVersion } from './version.js';

const REDACTED = '[redacted]';
const LOG_TAIL_BYTES = 262_144;
const BWRAP_TIMEOUT_MS = 5_000;

const SECRET_NAME = String.raw`key|token|secret|passw|passphrase|_pass|_pwd|credential|authorization|cookie`;
const LOOKS_SECRET = new RegExp(SECRET_NAME, 'i');
const NAME = String.raw`(?=[\w.-]*(?:${SECRET_NAME}))[\w.-]+`;
const SEPARATOR = String.raw`\\*["']?[^\S\n]*[:=]+>?\s*`;
// A name after a slash and before a colon is a file, as in "cannot read ~/.agentd/secrets.json: it is not valid JSON".
// Zod names a misspelled setting as 'Unrecognized key: "modle"', and a count such as "outputTokens: 512" is no secret.
const FIELD = String.raw`(?<![\w.-])(?<!\/(?=[\w.-]+:\s))(?<!unrecognized )(?![\w.-]*tokens${SEPARATOR}\d+\b)${NAME}${SEPARATOR}`;
const ALREADY = String.raw`\[redacted[^\]\s]*\]`;
const QUOTED = String.raw`(?<quote>\\*["'])[\s\S]*?(?:(?<!\\)\k<quote>|$)`;
// The end of a nested value is unknown in free text, so a list or an object under a secret name hides everything after it.
const NESTED = String.raw`[[{][\s\S]*`;
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=%[0-9A-Fa-f]{2}|\\[nrt]))`;

const RULES: readonly [pattern: RegExp, replacement: string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/(:\/\/)[^\s/"'?#]*@/g, `$1${REDACTED}@`],
  [new RegExp(String.raw`([?&#](?:code|state|sig|auth|jwt|[\w-]*signature|${NAME})=)[^&#\s"'<>]*`, 'gi'), `$1${REDACTED}`],
  [new RegExp(String.raw`((?<![\w-])(?:proxy-authorization|authorization|set-cookie|cookie)${SEPARATOR})(?!\s|\\*["'])[^\r\n"']+`, 'gi'), `$1${REDACTED}`],
  [/(\bBearer\s+)(?!\[redacted)[^\s"',]+/gi, `$1${REDACTED}`],
  [new RegExp(String.raw`^([^\S\n]*(?:export[^\S\n]+)?${FIELD})(?!\s|\\*["']|[[{])[^\r\n]+`, 'gim'), `$1${REDACTED}`],
  [new RegExp(String.raw`(${FIELD})(?:${ALREADY}|${QUOTED}|${NESTED}|[^\s"']+)`, 'gi'), `$1$<quote>${REDACTED}$<quote>`],
  [new RegExp(String.raw`((?<![\w-])--${NAME}\s+)(?:${ALREADY}|${QUOTED}|[^\s"']+)`, 'gi'), `$1$<quote>${REDACTED}$<quote>`],
  [/sk-ant-[\w-]+|gh[pousr]_\w{10,}|github_pat_\w+|glpat-[\w-]+|xox[a-z]-[\w-]+|xapp-[\w-]+|AIza[\w-]{10,}|GOCSPX-[\w-]+|ya29\.[\w-]+|eyJ[\w-]{5,}(?:\.[\w-]+)+/g, REDACTED],
  [new RegExp(String.raw`${START}(?:(?:sk|xai)-[\w-]{8,}|[sr]k_(?:live|test)_\w+|npm_\w{20,}|hf_\w{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})`, 'g'), REDACTED],
  // The daemon token has this shape. A SHA-256 digest does too, and hiding one costs little.
  [/(?:(?<![0-9a-f])|(?<=%[0-9a-f]{2}))[0-9a-f]{64}(?![0-9a-f])/gi, REDACTED],
];

type KnownSecret = [name: string, value: string];
export type RedactionOptions = { env?: NodeJS.ProcessEnv; userHome?: string };

function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

const readText = (path: string) => attempt(() => readFileSync(path, 'utf8'));
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function homePattern(userHome: string): RegExp | null {
  const paths = [attempt(() => realpathSync(userHome)), userHome].flatMap((path) => path?.replace(/\/+$/, '') || []);
  if (paths.length === 0) return null;
  const longestFirst = [...new Set(paths)].sort((a, b) => b.length - a.length);
  return new RegExp(String.raw`(?:${longestFirst.map(escapeRegExp).join('|')})(?![\w-]|\.\w)`, 'g');
}

function createRedactor({ env = process.env, userHome = homedir() }: RedactionOptions, known: KnownSecret[]): (text: string) => string {
  const secrets = new Secrets({});
  const fromEnv = Object.entries(env).flatMap(([name, value = '']): KnownSecret[] => (LOOKS_SECRET.test(name) ? [[name, value]] : []));
  for (const [name, value] of [...known, ...fromEnv]) {
    if (value.trim().length >= MIN_SECRET_LENGTH) secrets.hide({ [name]: value.trim() });
  }
  const home = homePattern(userHome);
  return (text) => {
    // Known values go first, because a pattern can hide a part of one and leave a rest that no longer matches.
    const clean = RULES.reduce((rest, [pattern, replacement]) => rest.replace(pattern, replacement), secrets.redact(text));
    return home ? clean.replace(home, '~') : clean;
  };
}

/** Hides credentials by their shape, by the name beside them, and by the values that `env` holds under secret names. */
export const redactSecrets = (text: string, options: RedactionOptions = {}): string => createRedactor(options, [])(text);

// The `discovery` record of a connector holds only what its server publishes, in words that log lines use too.
function namedSecrets(node: unknown, name: string, isSecret: boolean): KnownSecret[] {
  if (typeof node === 'string') return isSecret ? [[name, node]] : [];
  if (Array.isArray(node)) return node.flatMap((child) => namedSecrets(child, name, isSecret));
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, child]) => (key === 'discovery' ? [] : namedSecrets(child, key, isSecret || LOOKS_SECRET.test(key))));
}

function savedSecrets(home: string): KnownSecret[] {
  const text = readText(join(home, 'secrets.json')) ?? '{}';
  const file = z.record(z.string(), z.unknown()).safeParse(attempt(() => JSON.parse(text) as unknown)).data;
  if (file) {
    const { [CONNECTORS_KEY]: connectors, ...saved } = file;
    return [...namedSecrets(saved, '', true), ...namedSecrets(connectors, '', false)];
  }
  // A file that does not parse still holds secrets, so every text value in it counts as one.
  const pairs = text.matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g);
  return [...pairs].map(([, name = '', value = '']) => [name, attempt(() => String(JSON.parse(`"${value}"`))) ?? value]);
}

const knownSecrets = (home: string): KnownSecret[] => [
  ['DAEMON_TOKEN', readText(join(home, 'token')) ?? ''],
  ...savedSecrets(home),
  ...namedSecrets(attempt(() => JSON.parse(readText(join(home, 'config.json')) ?? '{}') as unknown), '', false),
];

// Zod drops every field that is not listed. The rules of a new line decide about all others.
const OldFields = z.object({
  time: z.string().optional(),
  level: z.string().optional(),
  source: z.string().optional(),
  message: z.string(),
  error: z.string().optional(),
  reason: z.string().optional(),
  method: z.string().optional(),
  path: z.string().optional(),
  url: z.string().optional(),
  count: z.number().optional(),
  server: z.string().optional(),
  tool: z.string().optional(),
  sessionId: z.string().optional(),
  jobId: z.string().optional(),
  routineId: z.string().optional(),
  scheduledFor: z.string().optional(),
});
export type LogEntry = z.infer<typeof OldFields> & Omit<CleanFields, keyof typeof OldFields.shape>;

const STACK_LINE = /^\s*at .*:\d+:\d+\)?$/;
const CRASH_LINE = /^agentd: |^\s*(?:✖|→ at|at) |^[\w.]*Error\b.*:|^Node\.js v/;
// JSON.parse repeats a piece of its input in its error, and that input can be a message.
const QUOTED_INPUT = /(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)?(?= is not valid JSON)|(?<=Unexpected token )'?[\s\S]'?(?=,)/g;
const withoutInput = (text: string) => text.replace(QUOTED_INPUT, '[input]');

const Head = z.object({ time: z.string(), level: z.string(), source: z.string(), message: z.string() });

/** A line of the log folder. It was clean when it was written, and stays so if something else changed the file. */
export function readJournalLine(line: string): LogEntry | null {
  const raw = attempt(() => JSON.parse(line) as unknown);
  const head = Head.safeParse(raw).data;
  return head ? { ...head, ...cleanFields(raw as Record<string, unknown>).clean } : null;
}

/**
 * A log can come from an older version, which wrote more in the first fields. Such a text can quote a saved API key. A reader of
 * the log does not open the keychain, so it does not know the keys in the encrypted file, and then an old line gets the rules of a new one.
 */
export function readLogLine(line: string, home: string): LogEntry | null {
  const hasUnknownKeys = existsSync(join(home, KEYS_FILE));
  if (!line.startsWith('{')) {
    if (!CRASH_LINE.test(line)) return null;
    return { message: hasUnknownKeys && !STACK_LINE.test(line) ? cleanText(line) : withoutInput(line) };
  }
  const raw = attempt(() => JSON.parse(line) as unknown);
  const old = OldFields.safeParse(raw).data;
  if (!old) return null;
  if (hasUnknownKeys) return { time: old.time, level: old.level, source: old.source, message: cleanText(old.message), ...cleanFields(raw as Record<string, unknown>).clean };
  const more = Object.fromEntries(Object.entries(raw as object).filter(([name]) => !Object.hasOwn(OldFields.shape, name)));
  return { ...old, ...(old.error !== undefined && { error: withoutInput(old.error) }), ...(old.reason !== undefined && { reason: withoutInput(old.reason) }), ...cleanFields(more).clean };
}

function readTail(path: string): string | null {
  return attempt(() => {
    if (!statSync(path).isFile()) return null;
    const file = openSync(path, 'r');
    try {
      const { size } = fstatSync(file);
      const start = Math.max(0, size - LOG_TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      const text = buffer.subarray(0, readSync(file, buffer, 0, buffer.length, start)).toString('utf8');
      return start === 0 ? text : text.slice(text.indexOf('\n') + 1);
    } finally {
      closeSync(file);
    }
  });
}

type LogReport = { path: string; entries: LogEntry[]; omittedLines: number };

/** The newest lines of ordinary work, with the newest start of agentd, which tells how long it runs. */
function readFolder(folder: string, maxLines: number): LogReport | null {
  if (!hasJournal(folder)) return null;
  const entries = readJournal(folder, LOG_TAIL_BYTES * 4).flatMap((line) => readJournalLine(line) ?? []).filter(({ level }) => level !== 'debug');
  const start = entries.findLastIndex(({ message }) => message === 'daemon started');
  const from = Math.max(0, entries.length - maxLines);
  return { path: folder, entries: [...(start !== -1 && start < from ? entries.slice(start, start + 1) : []), ...entries.slice(from)], omittedLines: 0 };
}

function readLog(path: string, home: string, maxLines: number): LogReport | null {
  const text = readTail(path);
  if (text === null) return null;
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const recent = lines.slice(Math.max(0, lines.length - maxLines));
  const entries = recent.flatMap((line) => readLogLine(line, home) ?? []);
  return { path, entries, omittedLines: recent.length - entries.length };
}

type DaemonReport = {
  home: string;
  state: 'running' | 'stopped' | 'unknown';
  url: string | null;
  workspace: string | null;
  config: 'readable' | 'missing' | 'invalid';
  provider: string | null;
};

const ConfigSummary = z.object({ provider: z.object({ kind: z.string().regex(/^[a-z-]{1,40}$/) }).optional(), workspace: z.string().optional() });

// A running daemon holds a lock on lock.sqlite. The kernel lists it, so nothing here opens the file and gets in the way of a daemon that starts.
function daemonState(home: string): DaemonReport['state'] {
  const lock = attempt(() => statSync(join(home, 'lock.sqlite'), { bigint: true, throwIfNoEntry: false }) ?? 'missing');
  if (lock === 'missing') return 'stopped';
  if (process.platform === 'win32') {
    try {
      const db = new Database(join(home, 'lock.sqlite'), { readonly: true, timeout: 0 });
      try {
        db.pragma('schema_version');
        return 'stopped';
      } finally {
        db.close();
      }
    } catch (error) {
      return error instanceof Database.SqliteError && error.code === 'SQLITE_BUSY' ? 'running' : 'unknown';
    }
  }
  const locks = readText('/proc/locks');
  if (lock === null || locks === null) return 'unknown';
  return locks.split('\n').some((line) => line.includes(' POSIX ') && line.includes(`:${lock.ino} `)) ? 'running' : 'stopped';
}

function describeDaemon(home: string): DaemonReport {
  const text = readText(join(home, 'config.json'));
  const parsed = ConfigSummary.safeParse(attempt(() => JSON.parse(text ?? '') as unknown));
  const missing = attempt(() => statSync(join(home, 'config.json'), { throwIfNoEntry: false }) === undefined) ?? false;
  const config = missing ? 'missing' : parsed.success ? 'readable' : 'invalid';
  const workspace = workspaceDirectory(home, parsed.data?.workspace);
  return {
    home,
    state: daemonState(home),
    url: attempt(() => readEndpoint(home)),
    workspace: config === 'invalid' ? null : (attempt(() => realpathSync(workspace)) ?? workspace),
    config,
    provider: parsed.data?.provider?.kind ?? null,
  };
}

type BwrapReport = { available: boolean; version: string | null };

/* Windows needs no bubblewrap. The field keeps its name, because the app and older clients read it. */
async function findBwrap(path: string | undefined): Promise<BwrapReport> {
  if (platform() === 'win32') return { available: existsSync(windowsHelper), version: null };
  try {
    const { stdout } = await promisify(execFile)('bwrap', ['--version'], { env: { PATH: path }, timeout: BWRAP_TIMEOUT_MS });
    return { available: true, version: /\d+(?:\.\d+)+/.exec(stdout)?.[0] ?? null };
  } catch {
    return { available: false, version: null };
  }
}

export type DiagnosticsReport = {
  collectedAt: string;
  skydockedVersion: string | null;
  nodeVersion: string;
  os: { platform: string; name: string | null; kernel: string; arch: string };
  bwrap: BwrapReport;
  daemon: DaemonReport;
  log: LogReport | null;
};

export type DiagnosticsOptions = RedactionOptions & {
  home?: string;
  /** The default is the log folder of the home, or an `agentd.log` that an older version left there. */
  logFile?: string;
  maxLogLines?: number;
};

/** Collects facts for a bug report. It reads local files and runs `bwrap --version`, and it writes nothing and sends nothing. */
export async function collectDiagnostics(options: DiagnosticsOptions = {}): Promise<DiagnosticsReport> {
  const { home = defaultHome(), env = process.env, maxLogLines = 100 } = options;
  const report: DiagnosticsReport = {
    collectedAt: new Date().toISOString(),
    skydockedVersion: ownVersion() ?? null,
    nodeVersion: process.version,
    os: { platform: platform(), name: attempt(() => parseEnv(readFileSync('/etc/os-release', 'utf8')).PRETTY_NAME) ?? null, kernel: release(), arch: arch() },
    bwrap: await findBwrap(env.PATH),
    daemon: describeDaemon(home),
    log: (options.logFile === undefined ? readFolder(logFolder(home), maxLogLines) : null) ?? readLog(options.logFile ?? join(home, 'agentd.log'), home, maxLogLines),
  };
  const redact = createRedactor(options, knownSecrets(home));
  return JSON.parse(JSON.stringify(report), (_, value: unknown) => (typeof value === 'string' ? redact(value) : value)) as DiagnosticsReport;
}

/** Hides what `collectDiagnostics` hides, including the token and the secrets that `secrets.json` and `config.json` hold. */
export const createHomeRedactor = (home: string, options: RedactionOptions = {}) => createRedactor(options, knownSecrets(home));
