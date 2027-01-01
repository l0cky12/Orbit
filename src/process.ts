import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isInside } from './config.js';
import { errorMessage } from './logger.js';
import { commandCABundle } from './trusted-ca.js';
import { windowsHelper } from './windows-storage.js';
import { checkWords, COMMAND_CA_PATH, COMMAND_PROXY_NODE, COMMAND_PROXY_PATH, LIMITED_SCOPE, programScript, READY_FD, REPORT_READY, sandboxOptions, WINDOWS_WORKSPACE, type Sandbox } from './sandbox.js';

const MARKER = 'AGENTD_OWNER';
const PIPE_GRACE_MS = 1_000;
const SCOPE_SETUP_MS = 5_000;
const CONTAINER_CLEANUP_MS = 5_000;
const WORKSPACE_ADMISSION_MS = 120_000;
const WINDOWS_VARIABLES = ['ComSpec', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'SystemDrive', 'SystemRoot', 'windir'];

const PLAIN_ENV = /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES)$/i;
/** The environment for a helper program. It leaves out every key and token of agentd. */
export const plainEnv = (more?: RegExp): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => (value !== undefined && (PLAIN_ENV.test(name) || more?.test(name)) ? [[name, value]] : [])));
export const ownerEnv = (home: string, owner: string) => ({ [MARKER]: `${home}:${owner}` });

function ownedPids(home: string): number[] {
  const isOwned = (variable: string) => variable.startsWith(`${MARKER}=${home}:`);
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    return [];
  }
  return entries
    .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid)
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').some(isOwned);
      } catch {
        return false;
      }
    })
    .map(Number);
}

export function kill(pid: number) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

export function killOwned(home: string): number {
  let killed = 0;
  for (let round = 0; round < 10; round++) {
    const pids = ownedPids(home);
    if (pids.length === 0) break;
    pids.forEach(kill);
    killed += pids.length;
  }
  return killed;
}

export type Captured = { bytes: Buffer; truncated: boolean };
const NO_OUTPUT: Captured = { bytes: Buffer.alloc(0), truncated: false };
export type CommandResult = {
  outcome: { kind: 'exited'; code: number } | { kind: 'killed'; signal: string } | { kind: 'timed_out' };
  stdout: Captured;
  stderr: Captured;
};
type Limits = { timeoutMs: number; captureBytes: number; signal: AbortSignal };
export type Command = Sandbox & Limits & { program: string; args: string[] };
type ProcessSpec = Limits & {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  inputFd: 0 | 3;
  feed(input: Writable): void;
  onReady?: (stdin: Writable) => void;
  stopsWithInput?: boolean;
  onOutput?: (chunk: Buffer, from: 'stdout' | 'stderr') => void;
};

function capture(stream: Readable, limit: number): () => Captured {
  const chunks: Buffer[] = [];
  let kept = 0;
  let truncated = false;
  stream.on('data', (chunk: Buffer) => {
    const part = chunk.subarray(0, limit - kept);
    if (part.length < chunk.length) truncated = true;
    if (part.length > 0) chunks.push(part);
    kept += part.length;
  });
  return () => ({ bytes: Buffer.concat(chunks), truncated });
}

// With a private network namespace the only egress is the mounted proxy socket.
const COMMAND_PROXY = `
const { connect, createServer } = require('node:net');
const { spawn } = require('node:child_process');
const [socketPath, program, ...args] = process.argv.slice(1);
const server = createServer(client => {
  const upstream = connect(socketPath);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
});
server.listen(0, '127.0.0.1', () => {
  const proxy = 'http://127.0.0.1:' + server.address().port;
  const env = { ...JSON.parse(process.env.SKYDOCKED_ROUTED_COMMAND_ENV), http_proxy: proxy, HTTP_PROXY: proxy, https_proxy: proxy, HTTPS_PROXY: proxy,
    all_proxy: proxy, ALL_PROXY: proxy, no_proxy: '', NO_PROXY: '' };
  const child = spawn(program, args, { env, stdio: 'inherit' });
  child.on('error', error => { console.error(error.message); process.exit(127); });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
});
`;

export async function runCommand(command: Command): Promise<CommandResult> {
  if (process.platform === 'win32') return runWindowsCommand(command);
  const deadline = performance.now() + command.timeoutMs;
  const remaining = () => deadline - performance.now();
  const caBundle = command.network ? commandCABundle(command.home) : null;
  const options = sandboxOptions({ ...command, env: {} }, caBundle ?? undefined);
  const trustEnv = caBundle === null ? {} : {
    SSL_CERT_FILE: COMMAND_CA_PATH,
    CURL_CA_BUNDLE: COMMAND_CA_PATH,
    GIT_SSL_CAINFO: COMMAND_CA_PATH,
    NODE_EXTRA_CA_CERTS: COMMAND_CA_PATH,
    REQUESTS_CA_BUNDLE: COMMAND_CA_PATH,
    PIP_CERT: COMMAND_CA_PATH,
  };
  const commandEnv = { ...command.env, ...trustEnv };
  const script = command.proxySocket
    ? programScript(
        COMMAND_PROXY_NODE,
        ['-e', COMMAND_PROXY, '--', COMMAND_PROXY_PATH, command.program, ...command.args],
        { SKYDOCKED_ROUTED_COMMAND_ENV: JSON.stringify(commandEnv) },
      )
    : programScript(command.program, command.args, commandEnv);
  const { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
  const env = { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, ...ownerEnv(command.home, 'command') };
  const setup = new AbortController();
  const setupTimeout = setTimeout(() => setup.abort(), SCOPE_SETUP_MS);
  let started = false;

  const launch = ([file = '', ...args]: string[], signal: AbortSignal) =>
    runProcess({
      file,
      args,
      cwd: '/',
      env,
      inputFd: 3,
      feed: (input) => void input.end(options),
      onReady: (stdin) => {
        if (signal.aborted || remaining() <= 0) return;
        started = true;
        clearTimeout(setupTimeout);
        stdin.end(script);
      },
      timeoutMs: remaining(),
      captureBytes: command.captureBytes,
      signal,
    });

  const sandbox = ['bwrap', '--args', '3', '--', '/bin/sh'];
  const limited = await launch([...LIMITED_SCOPE, ...sandbox], AbortSignal.any([command.signal, setup.signal])).catch(() => null);
  clearTimeout(setupTimeout);
  if (limited && (started || command.signal.aborted || limited.outcome.kind === 'timed_out')) return limited;
  if (remaining() <= 0) return { stdout: NO_OUTPUT, stderr: NO_OUTPUT, ...limited, outcome: { kind: 'timed_out' } };
  return launch(sandbox, command.signal);
}

function windowsSystem(): Record<string, string> {
  const variables = Object.fromEntries(WINDOWS_VARIABLES.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  // PowerShell looks for a command in every folder of this list, and other software can add folders that a container cannot open.
  const modules = [`${variables.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`, `${variables.ProgramFiles}\\WindowsPowerShell\\Modules`];
  return { ...variables, PSModulePath: modules.join(';') };
}

async function runWindowsCommand({ program, args, env, home, workspace, cwd, network = false, ...limits }: Command): Promise<CommandResult> {
  checkWords(program, args, env);
  const inside = (path: string) => WINDOWS_WORKSPACE + relative(workspace, path);
  const request = { home, workspace, cwd: inside(cwd), program: isAbsolute(program) && isInside(workspace, program) ? inside(program) : program, args, env: { ...windowsSystem(), ...env }, network };
  return runWindowsHelper('sandbox', request, limits);
}

async function runWindowsHelper(task: 'sandbox' | 'prepare-sandbox', request: object, limits: Limits): Promise<CommandResult> {
  return runProcess({
    file: windowsHelper,
    args: [task],
    cwd: dirname(windowsHelper),
    env: windowsSystem(),
    inputFd: 0,
    feed: (input) => void input.write(`${JSON.stringify(request)}\n`),
    stopsWithInput: true,
    ...limits,
  });
}

export async function runProcess(spec: ProcessSpec): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const job = process.platform === 'win32' && spec.inputFd === 0 && !spec.stopsWithInput;
    const child = spawn(job ? windowsHelper : spec.file, job ? ['run', spec.file, ...spec.args] : spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: spec.inputFd === 0 ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'],
    });
    const [outputPipe, errorPipe, inputPipe] = [child.stdio[1], child.stdio[2], child.stdio[spec.inputFd]] as [Readable, Readable, Writable];
    inputPipe.on('error', () => {});
    spec.feed(inputPipe);
    const readyPipe = child.stdio[READY_FD] as Readable | undefined;
    if (spec.onReady && child.stdin && readyPipe) {
      const { stdin } = child;
      stdin.on('error', () => {});
      stdin.write(REPORT_READY);
      readyPipe.once('data', () => {
        readyPipe.destroy();
        spec.onReady?.(stdin);
      });
    }
    const stdout = capture(outputPipe, spec.captureBytes);
    const stderr = capture(errorPipe, spec.captureBytes);
    outputPipe.on('data', (chunk: Buffer) => spec.onOutput?.(chunk, 'stdout'));
    errorPipe.on('data', (chunk: Buffer) => spec.onOutput?.(chunk, 'stderr'));
    let stopped = false;
    let cleanup: NodeJS.Timeout | undefined;
    const killAll = () => {
      if (process.platform === 'win32') {
        if (child.exitCode !== null || child.signalCode !== null) return;
        stopped = true;
        if (!spec.stopsWithInput) return void child.kill('SIGKILL');
        inputPipe.end();
        cleanup ??= setTimeout(() => child.kill('SIGKILL'), CONTAINER_CLEANUP_MS);
      } else if (child.pid !== undefined) kill(-child.pid);
    };
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      killAll();
    }, spec.timeoutMs);
    let pipeGrace: NodeJS.Timeout | undefined;
    const settle = () => {
      clearTimeout(timeout);
      clearTimeout(pipeGrace);
      clearTimeout(cleanup);
      spec.signal.removeEventListener('abort', killAll);
    };
    if (spec.signal.aborted) killAll();
    else spec.signal.addEventListener('abort', killAll, { once: true });
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('exit', () => {
      settle();
      killAll();
      inputPipe.destroy();
      pipeGrace = setTimeout(() => {
        outputPipe.destroy();
        errorPipe.destroy();
        readyPipe?.destroy();
      }, PIPE_GRACE_MS);
    });
    child.on('close', (code, signal) => {
      settle();
      resolve({ outcome: outcomeOf(timedOut, stopped ? null : code, stopped ? 'SIGKILL' : signal), stdout: stdout(), stderr: stderr() });
    });
  });
}

function outcomeOf(timedOut: boolean, code: number | null, signal: string | null): CommandResult['outcome'] {
  if (timedOut) return { kind: 'timed_out' };
  return code === null ? { kind: 'killed', signal: signal ?? 'unknown' } : { kind: 'exited', code };
}

export async function sandboxProblem(home: string, workspace: string, signal = new AbortController().signal): Promise<string | null> {
  const windows = process.platform === 'win32';
  try {
    if (windows) {
      const { outcome, stderr } = await runWindowsHelper('prepare-sandbox', { home, workspace }, { timeoutMs: WORKSPACE_ADMISSION_MS, captureBytes: 1_000, signal });
      if (outcome.kind !== 'exited' || outcome.code !== 0) return stderr.bytes.toString().trim() || `preparing the workspace ended with ${JSON.stringify(outcome)}`;
    }
    const { outcome, stderr } = await runCommand({
      ...(windows ? { program: 'cmd.exe', args: ['/d', '/c', 'exit'], env: { PATH: process.env.PATH ?? '' } } : { program: 'true', args: [], env: { PATH: '/usr/bin:/bin' } }),
      cwd: workspace,
      home,
      workspace,
      // The first start after an installation waits for the virus scanner of Windows.
      timeoutMs: windows ? 30_000 : 10_000,
      captureBytes: 1_000,
      signal,
    });
    if (outcome.kind === 'exited' && outcome.code === 0) return null;
    return stderr.bytes.toString().trim() || `the test command ended with ${JSON.stringify(outcome)}`;
  } catch (error) {
    return errorMessage(error);
  }
}
