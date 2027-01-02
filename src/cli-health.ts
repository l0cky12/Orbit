import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from './client.js';
import { readConfigFile } from './config.js';
import { collectDiagnostics, createHomeRedactor, type DiagnosticsReport } from './diagnostics.js';
import type { PendingApproval, SessionView } from './engine.js';
import { errorMessage } from './logger.js';
import { sandboxProblem } from './process.js';
import { windowsPrivateStorage } from './windows-storage.js';

const SUPPORTED_NODE_MAJOR = 24;
const TOOLS_TIMEOUT_MS = 5_000;
const START_AGENTD = process.platform === 'win32' ? 'open Skydocked' : 'run agentd, run systemctl --user start agentd, or open Skydocked';

type Outcome = 'pass' | 'warn' | 'fail';
type Check = { name: string; outcome: Outcome; detail: string; fix: string | null };

const pass = (name: string, detail: string): Check => ({ name, outcome: 'pass', detail, fix: null });
const warn = (name: string, detail: string, fix: string): Check => ({ name, outcome: 'warn', detail, fix });
const fail = (name: string, detail: string, fix: string): Check => ({ name, outcome: 'fail', detail, fix });

type Redact = (text: string) => string;
type Reached = { state: 'stopped' } | { state: 'unreachable'; error: string } | { state: 'running'; api: ApiClient };

/** Only text from the daemon goes through `redact`. The rest is paths, modes and key names, and hiding a key name would hide the fix. */
async function reachDaemon(home: string, report: DiagnosticsReport, redact: Redact): Promise<Reached> {
  if (report.daemon.state === 'stopped') return { state: 'stopped' };
  try {
    const api = ApiClient.local(home);
    await api.call('GET', '/v1/health');
    return { state: 'running', api };
  } catch (error) {
    return { state: 'unreachable', error: redact(errorMessage(error)) };
  }
}

function checkNode(): Check {
  const major = Number(process.versions.node.split('.')[0]);
  if (major === SUPPORTED_NODE_MAJOR) return pass('node', `Node ${process.version}`);
  return fail('node', `Node ${process.version} is not supported`, `install Node ${SUPPORTED_NODE_MAJOR}`);
}

function checkPrivate(name: string, path: string, kind: 'folder' | 'file'): Check {
  const mode = kind === 'folder' ? '700' : '600';
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    if (stats === undefined) return fail(name, `${path} does not exist`, `start agentd once, which creates it: ${START_AGENTD}`);
    if (stats.isDirectory() !== (kind === 'folder')) return fail(name, `${path} is not a ${kind}`, 'move it away, and start agentd again');
    if (process.platform === 'win32') windowsPrivateStorage([path], { action: 'check' });
    else if ((stats.mode & 0o077) !== 0) return fail(name, `other users can open ${path} (mode ${(stats.mode & 0o777).toString(8)})`, `chmod ${mode} ${path}`);
    return pass(name, `${path} is private`);
  } catch (error) {
    if (process.platform === 'win32') return fail(name, errorMessage(error), `check the owner and permissions of ${path} in Properties > Security`);
    return fail(name, `cannot read ${path}: ${errorMessage(error)}`, `check the owner and the mode of ${path}`);
  }
}

function checkConfig(home: string, redact: Redact): Check {
  const path = join(home, 'config.json');
  try {
    readConfigFile(home);
    return pass('config', existsSync(path) ? `${path} is valid` : `${path} does not exist, so agentd uses the defaults`);
  } catch (error) {
    return fail('config', `agentd cannot start with ${path}: ${redact(errorMessage(error))}`, `correct ${path}. docs/reference.md lists its settings`);
  }
}

function checkDaemon({ daemon: { state, url } }: DiagnosticsReport, reached: Reached): Check {
  switch (reached.state) {
    case 'stopped':
      return fail('daemon', 'agentd is not running', `${START_AGENTD}. If it stops at once, agentctl logs shows why`);
    case 'unreachable':
      return fail('daemon', `agentd does not answer: ${reached.error}`, 'restart agentd, and read its log with agentctl logs');
    case 'running':
      return pass('daemon', `agentd answers at ${url ?? 'its address'}${state === 'unknown' ? ', but this system cannot tell which process holds its lock' : ''}`);
    default:
      return reached satisfies never;
  }
}

/** What `agentd` found when it started. The answer waits for every MCP server, so a slow one leaves this unknown. */
async function isCommandOff(reached: Reached): Promise<boolean> {
  if (reached.state !== 'running') return false;
  try {
    const { tools } = await reached.api.call<{ tools: { name: string; available: boolean }[] }>('GET', '/v1/tools', undefined, AbortSignal.timeout(TOOLS_TIMEOUT_MS));
    return !tools.some(({ name, available }) => name === 'run_command' && available);
  } catch {
    return false;
  }
}

/** Runs the check of agentd. A workspace that agentd did not create yet stays missing, and an empty folder takes its place. */
export async function bwrapProblem(home: string): Promise<string | null> {
  let empty: string | undefined;
  try {
    const config = readConfigFile(home);
    if (existsSync(config.workspace)) return await sandboxProblem(config.home, config.workspace);
  } catch {
    // The config check reports this.
  }
  try {
    empty = mkdtempSync(join(tmpdir(), 'agentctl-doctor-'));
    return await sandboxProblem(home, empty);
  } catch (error) {
    return errorMessage(error);
  } finally {
    if (empty !== undefined) rmSync(empty, { recursive: true, force: true });
  }
}

function bwrapFix(problem: string): string {
  if (problem.includes("Can't mount proc")) return 'this container hides parts of /proc, which bubblewrap needs. docs/hetzner-recovery.md has the fix for a Hetzner box';
  if (!/permission|not permitted/i.test(problem)) return 'correct this, then restart agentd';
  return 'allow bubblewrap to create a user namespace, then restart agentd. docs/troubleshooting.md has the steps under "Bots cannot run commands on Ubuntu"';
}

async function checkSandbox(home: string, { bwrap }: DiagnosticsReport, reached: Reached, redact: Redact): Promise<Check> {
  const isOff = await isCommandOff(reached);
  if (process.platform === 'win32') {
    // The check of agentd changes the permissions of the workspace on Windows, so doctor does not run it there.
    if (!bwrap.available) return warn('sandbox', 'the Windows sandbox is missing, so agentd turns run_command off', 'reinstall Skydocked');
    if (isOff) return warn('sandbox', 'the Windows sandbox did not start, so agentd turned run_command off', 'restart Skydocked. If that does not help, agentctl logs shows why');
    return pass('sandbox', 'Windows AppContainer');
  }
  const problem = await bwrapProblem(home);
  if (problem === 'spawn bwrap ENOENT') return warn('bwrap', 'bubblewrap (bwrap) is not installed, so agentd turns run_command off', 'install the bubblewrap package, then restart agentd');
  if (problem !== null) return warn('bwrap', `bubblewrap cannot start a sandbox, so Bots cannot run commands: ${redact(problem)}`, bwrapFix(problem));
  if (isOff) return warn('bwrap', 'bubblewrap works now, but it did not when agentd started, so run_command is off', 'restart agentd. If that does not help, agentctl logs shows why');
  return pass('bwrap', `bubblewrap ${bwrap.version ?? ''}`.trim());
}

type ProviderOverview = {
  configured: { provider: string; model?: string };
  api: { provider: string; key: { name: string; configured: boolean } | null; problem: string | null }[];
  cli: { provider: string; name: string; path: string | null; problem: string | null; signedIn: boolean | null; worksSignedOut?: boolean }[];
};

async function checkProvider({ daemon }: DiagnosticsReport, reached: Reached, redact: Redact): Promise<Check> {
  if (reached.state !== 'running') return warn('provider', `${daemon.provider ?? 'the default provider'} is chosen, but only a running agentd can check it`, START_AGENTD);
  let overview: ProviderOverview;
  try {
    overview = await reached.api.call<ProviderOverview>('GET', '/v1/providers');
  } catch (error) {
    return fail('provider', `agentd cannot list its providers: ${redact(errorMessage(error))}`, 'read the log with agentctl logs');
  }
  const { configured, api, cli } = overview;
  const chosen = `${configured.provider}${configured.model ? ` with ${configured.model}` : ''}`;
  const keyed = api.find(({ provider }) => provider === configured.provider);
  const tool = cli.find(({ provider }) => provider === configured.provider);
  if (keyed?.key && !keyed.key.configured) {
    return fail('provider', `${chosen} has no API key ${keyed.key.name}`, `save the key in the settings of Skydocked, or set ${keyed.key.name} for agentd`);
  }
  if (keyed?.problem) return fail('provider', `${chosen} cannot start: ${redact(keyed.problem)}`, 'correct the provider in config.json');
  if (tool?.path === null) return fail('provider', `${chosen} needs ${tool.name}, which is not installed`, `install ${tool.name}`);
  if (tool?.problem) return fail('provider', `${chosen} cannot start: ${redact(tool.problem)}`, `install a supported version of ${tool.name}`);
  if (tool?.signedIn === false && !tool.worksSignedOut) return fail('provider', `${chosen} needs ${tool.name}, which is not signed in`, `sign in to ${tool.name} in the settings of Skydocked`);
  if (tool?.signedIn === null) return warn('provider', `${chosen} needs ${tool.name}, and agentd cannot tell whether it is signed in`, `run ${tool.name} once by hand`);
  return pass('provider', chosen);
}

export type DoctorReport = { ok: boolean; checks: Check[] };

export async function runDoctor(home: string): Promise<DoctorReport> {
  const report = await collectDiagnostics({ home, maxLogLines: 0 });
  const redact = createHomeRedactor(home);
  const reached = await reachDaemon(home, report, redact);
  const checks = [
    checkNode(),
    checkPrivate('home', home, 'folder'),
    checkConfig(home, redact),
    checkDaemon(report, reached),
    checkPrivate('token', join(home, 'token'), 'file'),
    await checkSandbox(home, report, reached, redact),
    await checkProvider(report, reached, redact),
  ];
  return { ok: checks.every(({ outcome }) => outcome !== 'fail'), checks };
}

export function renderDoctor({ checks }: DoctorReport): string {
  const width = Math.max(...checks.map(({ name }) => name.length));
  const lines = checks.flatMap(({ name, outcome, detail, fix }) => [
    `${outcome.toUpperCase().padEnd(4)}  ${name.padEnd(width)}  ${detail}`,
    ...(fix === null ? [] : [`${' '.repeat(width + 8)}fix: ${fix}`]),
  ]);
  const count = (outcome: Outcome) => checks.filter((check) => check.outcome === outcome).length;
  return [...lines, '', `${count('pass')} passed, ${count('warn')} warned, ${count('fail')} failed`].join('\n');
}

type Counts = { sessions: number; approvals: number; routines: number };

export type DaemonStatus = { url: string | null; version: string | null } & (
  | { state: 'stopped' }
  | { state: 'unreachable'; error: string }
  | { state: 'running'; counts: Counts }
);

async function countItems(api: ApiClient): Promise<Counts> {
  const [{ sessions }, { approvals }, { routines }] = await Promise.all([
    api.call<{ sessions: SessionView[] }>('GET', '/v1/sessions'),
    api.call<{ approvals: PendingApproval[] }>('GET', '/v1/approvals'),
    api.call<{ routines: unknown[] }>('GET', '/v1/routines'),
  ]);
  return { sessions: sessions.length, approvals: approvals.length, routines: routines.length };
}

/** `sessions` counts the newest 50 sessions at most, because the daemon lists no more. */
export async function readStatus(home: string): Promise<DaemonStatus> {
  const report = await collectDiagnostics({ home, maxLogLines: 0 });
  const known = { url: report.daemon.url, version: report.skydockedVersion };
  const redact = createHomeRedactor(home);
  const reached = await reachDaemon(home, report, redact);
  const unreachable = (error: string) => ({ ...known, state: 'unreachable' as const, error });
  switch (reached.state) {
    case 'stopped':
      return { ...known, state: 'stopped' };
    case 'unreachable':
      return unreachable(reached.error);
    case 'running':
      return countItems(reached.api).then(
        (counts) => ({ ...known, state: 'running', counts }),
        (error: unknown) => unreachable(redact(errorMessage(error))),
      );
    default:
      return reached satisfies never;
  }
}

function statusDetails(status: DaemonStatus): [string, string | number][] {
  switch (status.state) {
    case 'stopped':
      return [];
    case 'unreachable':
      return [['error', status.error]];
    case 'running':
      return Object.entries(status.counts);
    default:
      return status satisfies never;
  }
}

export function renderStatus(status: DaemonStatus): string {
  const rows: [string, string | number | null][] = [['daemon', status.state], ['address', status.url], ['version', status.version], ...statusDetails(status)];
  return rows.flatMap(([name, value]) => (value === null ? [] : [`${name.padEnd(9)}  ${value}`])).join('\n');
}
