import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, execFileSync, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, aroundEach, expect, type TestContext } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon, type Override } from '../src/daemon.js';
import type { Db } from '../src/db.js';
import type { SessionView } from '../src/engine.js';
import { openKeychain } from '../src/keychain.js';
import type { AgentEvent } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import type { Provider } from '../src/provider.js';
import { windowsPrivateStorage } from '../src/windows-storage.js';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const everythingServer = join(root, 'node_modules/@modelcontextprotocol/server-everything/dist/index.js');

const WINDOWS = process.platform === 'win32';

/** Without Developer Mode, Windows lets only an administrator link to a file. The Windows job in CI does. A junction to a folder needs no right. */
export const canLinkFiles = !WINDOWS || linksFiles();
function linksFiles(): boolean {
  const folder = mkdtempSync(join(tmpdir(), 'agentd-link-'));
  try {
    symlinkSync('target', join(folder, 'link'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const cleanups: Array<() => Promise<unknown>> = [];
export const onFileFinished = (cleanup: () => Promise<unknown>) => void cleanups.unshift(cleanup);
afterAll(async () => {
  const errors: unknown[] = [];
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'File cleanup failed');
});

const currentTest = new AsyncLocalStorage<TestContext>();
if (WINDOWS) aroundEach((run, context) => currentTest.run(context, run));

function stopWithTest(stop: () => Promise<void>) {
  const test = currentTest.getStore();
  if (test) test.onTestFinished(stop);
  else onFileFinished(stop);
}

export function allowOtherReaders(path: string, mode = 0o644) {
  if (WINDOWS) execFileSync('icacls.exe', [path, '/grant', '*S-1-1-0:R']);
  else chmodSync(path, mode);
}

export function expectPrivateFile(path: string) {
  if (WINDOWS) {
    expect(statSync(path).isFile()).toBe(true);
    expect(() => windowsPrivateStorage([path], { action: 'check' })).not.toThrow();
  } else {
    expect(statSync(path).mode & 0o777).toBe(0o600);
  }
}

export function closeLater(db: Db): Db {
  onFileFinished(async () => void db.close());
  return db;
}

/** Turns a new database into one from before version 15, for a test of an upgrade. */
export const BEFORE_MEMORY_SOURCES = `
  DROP TABLE memory_sources; DROP TABLE memory_relations; DROP INDEX memories_by_fact;
  ALTER TABLE memories DROP COLUMN applies; ALTER TABLE memories DROP COLUMN share_refused;
  CREATE UNIQUE INDEX one_memory_per_fact_in_scope ON memories (COALESCE(scope, ''), fact_key);
`;

export type Home = { path: string; workspace: string; file(name: string): string; read(name: string): string | null };

export function makeHome(config: Record<string, unknown> = {}, secrets: Record<string, string> = {}, folder = tmpdir()): Home {
  const path = realpathSync(mkdtempSync(join(folder, 'agentd-test-')));
  if (WINDOWS) windowsPrivateStorage([path], { action: 'secure' });
  writeFileSync(join(path, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, ...config }));
  writeFileSync(join(path, 'secrets.json'), JSON.stringify(secrets), { mode: 0o600 });
  onFileFinished(() => rm(path, { recursive: true, force: true, maxRetries: WINDOWS ? 5 : 0 }));
  const workspace = join(path, 'workspace');
  const file = (name: string) => join(workspace, name);
  return {
    path,
    workspace,
    file,
    read: (name) => {
      try {
        return readFileSync(file(name), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

export const call = (tool: string, input: unknown) => `call ${tool} ${JSON.stringify(input)}`;

/** One script for sh, and for Node on Windows, where no sh runs in the sandbox. `js` can use `fs` and `start`, which leaves a program running. */
export type Script = { sh: string; js: string };
const FOR_SCRIPTS = "const fs = require('fs'); const start = (file, ...args) => require('child_process').spawn(file, args, { stdio: 'ignore' });";
export const scripted = ({ sh, js }: Script) => (WINDOWS ? { program: 'node', args: ['-e', `${FOR_SCRIPTS} ${js}`] } : { program: 'sh', args: ['-c', sh] });
export const shell = (script: Script, more: Record<string, unknown> = {}) => call('run_command', { ...scripted(script), ...more });
export const writeLine = (file: string, text = 'x'): Script => ({ sh: `echo ${text} > ${file}`, js: `fs.writeFileSync('${file}', '${text}\\n');` });
export const appendLine = (file: string, text = 'x'): Script => ({ sh: `echo ${text} >> ${file}`, js: `fs.appendFileSync('${file}', '${text}\\n');` });
export const touch = (file: string) => (WINDOWS ? scripted({ sh: '', js: `fs.writeFileSync('${file}', '');` }) : { program: 'touch', args: [file] });
/** Two programs that sleep. The first one outlives the script that started it. */
export const sleepTwice = (nap: string, { sh, js }: Script = { sh: '', js: '' }): Script => {
  const sleep = `start('powershell.exe', '-NoProfile', '-Command', 'Start-Sleep', '${nap}');`;
  return { sh: `${sh && `${sh}; `}sleep ${nap} & sleep ${nap}; true`, js: `${js} ${sleep} ${sleep}` };
};

export async function until<T>(what: string, probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, timeoutMs = WINDOWS ? 45_000 : 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export class Session {
  readonly #api: ApiClient;
  readonly id: string;

  constructor(api: ApiClient, id: string) {
    this.#api = api;
    this.id = id;
  }

  static async create(api: ApiClient): Promise<Session> {
    return new Session(api, (await api.call<SessionView>('POST', '/v1/sessions', {})).id);
  }

  view = () => this.#api.call<SessionView>('GET', `/v1/sessions/${this.id}`);
  events = async () => (await this.#api.call<{ events: AgentEvent[] }>('GET', `/v1/sessions/${this.id}/events`)).events;
  post = (text: string, turnId?: string) => this.#api.call<{ result: string }>('POST', `/v1/sessions/${this.id}/messages`, { text, ...(turnId ? { turnId } : {}) });
  decide = (callId: string, decision: 'approve' | 'deny', note = '') =>
    this.#api.call<{ result: string }>('POST', `/v1/sessions/${this.id}/approvals/${callId}`, { decision, note });

  stop = () => this.#api.stopTurn(this.id);

  settled = () =>
    until('the session to settle', async () => {
      const view = await this.view();
      return view.status !== 'running' && view;
    });

  async send(text: string): Promise<SessionView> {
    await this.post(text);
    return this.settled();
  }

  async decideNext(decision: 'approve' | 'deny', note = ''): Promise<SessionView> {
    const pending = (await this.settled()).approvals[0];
    if (!pending) throw new Error('no call is waiting for approval');
    await this.decide(pending.callId, decision, note);
    return this.settled();
  }

  async approveAll(): Promise<SessionView> {
    let view = await this.settled();
    while (view.approvals.length > 0) view = await this.decideNext('approve');
    return view;
  }

  async results(): Promise<Array<{ status: string; output: string }>> {
    return (await this.events()).flatMap((event) => (event.kind === 'tool_result' ? [{ status: event.status, output: event.output }] : []));
  }

  async reply(): Promise<string> {
    const last = (await this.events()).findLast((event) => event.kind === 'assistant_message');
    return last?.kind === 'assistant_message' ? last.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('') : '';
  }
}

export type DaemonProcess = { child: ChildProcess; api: ApiClient; log: string[]; exited: Promise<unknown>; kill(signal?: NodeJS.Signals): Promise<void> };

export class DaemonExit extends Error {
  readonly child: ChildProcess;

  constructor(child: ChildProcess, log: string[]) {
    super(`the daemon exited (${child.signalCode ?? child.exitCode}), pid ${child.pid}: ${log.join('\n')}`);
    this.child = child;
  }
}

export async function spawnDaemon(home: Home, options: { entry?: string; env?: Record<string, string> } = {}): Promise<DaemonProcess> {
  const child = spawn(process.execPath, [options.entry ?? 'dist/main.js'], {
    cwd: root,
    env: { ...process.env, AGENTD_HOME: home.path, ...(WINDOWS && { SKYDOCKED_AGENTD_PARENT: '1', USERPROFILE: join(home.path, 'profile') }), ...options.env },
    windowsHide: true,
  });
  if (!WINDOWS) child.stdin.end();
  const exited = once(child, 'exit');
  const outputRead = once(child, 'close');
  const log: string[] = [];
  for (const input of [child.stdout, child.stderr]) createInterface({ input }).on('line', (line) => log.push(line));
  const kill = async (signal: NodeJS.Signals = 'SIGKILL') => {
    if (WINDOWS && signal === 'SIGTERM') child.stdin.end();
    else child.kill(signal);
    await outputRead;
  };
  stopWithTest(() => kill());
  await until('the daemon to start', async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      await outputRead;
      throw new DaemonExit(child, log);
    }
    return log.some((line) => line.includes('"daemon started"'));
  });
  return { child, api: ApiClient.fromHome(home.path), log, exited, kill };
}

export const startCli = (home: Home, args: string[], env: Record<string, string> = {}) =>
  spawn(process.execPath, ['dist/cli.js', ...args], { cwd: root, env: { ...process.env, AGENTD_HOME: home.path, ...env } });

export async function runCli(home: Home, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return finished(startCli(home, args));
}

export async function finished(child: ChildProcessWithoutNullStreams): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const [code] = (await once(child, 'close')) as [number];
  return { code, stdout, stderr };
}

const processesWhere = (matches: (read: (file: string) => string) => boolean): number[] =>
  readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number)
    .filter((pid) => {
      try {
        return matches((file) => readFileSync(`/proc/${pid}/${file}`, 'utf8'));
      } catch {
        return false;
      }
    });

export const linuxProcessesNaming = (text: string) => processesWhere((read) => read('cmdline').includes(text));

export async function processesNaming(text: string): Promise<number[]> {
  if (!WINDOWS) return linuxProcessesNaming(text);
  const query = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:WANTED) } | ForEach-Object ProcessId';
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { env: { ...process.env, WANTED: text }, windowsHide: true });
  return stdout.split(/\s+/).filter(Boolean).map(Number);
}
/** A lookup takes about a second on Windows, so a limit on how long something may take has to leave time for it. */
export const withLookup = (ms: number) => (WINDOWS ? ms + 10_000 : ms);
export const sleepers = (nap: string) => processesNaming(WINDOWS ? `Start-Sleep ${nap}` : `sleep\0${nap}`);
export const mcpArgs = (...args: string[]) => (WINDOWS ? ['--import', new URL('./record-mcp.mjs', import.meta.url).href, ...args] : args);

export function mcpProcesses(home: Home) {
  if (!WINDOWS) return processesWhere((read) => read('environ').includes(`AGENTD_OWNER=${home.path}:mcp:`));
  return runningPids(home.path);
}

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
};

/** Windows soon gives the id of an ended program to another one, which then started later than the file says. */
export function runningPids(directory: string): number[] {
  const file = join(directory, 'pids');
  if (!existsSync(file)) return [];
  const recorded = new Map(readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => line.split(' ').map(Number) as [number, number]));
  const pids = [...recorded.keys()].filter(isRunning);
  if (pids.length === 0) return [];
  const query = `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $(([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds())" }`;
  const found = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${query}; exit 0`], { encoding: 'utf8', windowsHide: true });
  return found.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    const [pid = 0, startedAt = 0] = line.split(' ').map(Number);
    return startedAt <= (recorded.get(pid) ?? 0) + 50 ? [pid] : [];
  });
}

let naps = 0;
export const uniqueNap = () => `300.${process.pid}${String(naps++).padStart(4, '0')}`;

export async function startInProcess(home: Home, provider: Provider | null = new FakeProvider(), override: Override = {}) {
  const daemon = await startDaemon(home.path, { ...(provider && { provider }), openVault: () => openKeychain({ home: home.path, backend: 'encrypted-file' }), ...override });
  stopWithTest(() => daemon.stop().catch(() => {}));
  return { daemon, api: new ApiClient(daemon.url, daemon.token) };
}

export async function runEverything(api: ApiClient) {
  const settings = await api.call<object>('GET', '/v1/permissions');
  await api.call('PUT', '/v1/permissions', { ...settings, mode: 'run' });
}
