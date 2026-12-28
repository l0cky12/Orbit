import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { errorMessage } from './logger.js';
import { commandCABundle } from './trusted-ca.js';
import { COMMAND_CA_PATH, COMMAND_PROXY_NODE, COMMAND_PROXY_PATH, LIMITED_SCOPE, programScript, READY_FD, REPORT_READY, sandboxOptions, type Sandbox } from './sandbox.js';

const MARKER = 'AGENTD_OWNER';
const PIPE_GRACE_MS = 1_000;
const SCOPE_SETUP_MS = 5_000;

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
  onOutput?: (chunk: Buffer) => void;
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
  const env = { ...JSON.parse(process.env.ORBIT_ROUTED_COMMAND_ENV), http_proxy: proxy, HTTP_PROXY: proxy, https_proxy: proxy, HTTPS_PROXY: proxy,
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
        { ORBIT_ROUTED_COMMAND_ENV: JSON.stringify(commandEnv) },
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

export async function runProcess(spec: ProcessSpec): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.file, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      detached: true,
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
    if (spec.onOutput) for (const pipe of [outputPipe, errorPipe]) pipe.on('data', spec.onOutput);
    const killAll = () => {
      if (child.pid !== undefined) kill(-child.pid);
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
      resolve({ outcome: outcomeOf(timedOut, code, signal), stdout: stdout(), stderr: stderr() });
    });
  });
}

function outcomeOf(timedOut: boolean, code: number | null, signal: string | null): CommandResult['outcome'] {
  if (timedOut) return { kind: 'timed_out' };
  return code === null ? { kind: 'killed', signal: signal ?? 'unknown' } : { kind: 'exited', code };
}

export async function sandboxProblem(home: string, workspace: string): Promise<string | null> {
  try {
    const { outcome, stderr } = await runCommand({
      program: 'true',
      args: [],
      cwd: workspace,
      env: { PATH: '/usr/bin:/bin' },
      home,
      workspace,
      timeoutMs: 10_000,
      captureBytes: 1_000,
      signal: new AbortController().signal,
    });
    if (outcome.kind === 'exited' && outcome.code === 0) return null;
    return stderr.bytes.toString().trim() || `the test command ended with ${JSON.stringify(outcome)}`;
  } catch (error) {
    return errorMessage(error);
  }
}
