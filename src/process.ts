import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { errorMessage } from './logger.js';
import { LIMITED_SCOPE, programScript, sandboxOptions, type Sandbox } from './sandbox.js';

const MARKER = 'AGENTD_OWNER';
const PIPE_GRACE_MS = 1_000;
const SCOPE_PROBE_MS = 5_000;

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

function kill(pid: number) {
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
  script?: string;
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

async function canLimit(env: ProcessSpec['env'], signal: AbortSignal): Promise<boolean> {
  const [file = '', ...args] = [...LIMITED_SCOPE, 'true'];
  try {
    const { outcome } = await runProcess({ file, args, cwd: '/', env, inputFd: 0, feed: (input) => void input.end(), timeoutMs: SCOPE_PROBE_MS, captureBytes: 0, signal });
    return outcome.kind === 'exited' && outcome.code === 0;
  } catch {
    return false;
  }
}

export async function runCommand(command: Command): Promise<CommandResult> {
  const options = sandboxOptions(command);
  const script = programScript(command.program, command.args);
  const { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
  const env = { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, ...ownerEnv(command.home, 'command') };
  const sandbox = ['bwrap', '--args', '3', '--', '/bin/sh'];
  const [file = '', ...args] = (await canLimit(env, command.signal)) ? [...LIMITED_SCOPE, ...sandbox] : sandbox;
  return runProcess({
    file,
    args,
    cwd: '/',
    env,
    inputFd: 3,
    feed: (input) => void input.end(options),
    script,
    timeoutMs: command.timeoutMs,
    captureBytes: command.captureBytes,
    signal: command.signal,
  });
}

export async function runProcess(spec: ProcessSpec): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.file, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      detached: true,
      stdio: spec.inputFd === 0 ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    const [outputPipe, errorPipe, inputPipe] = [child.stdio[1], child.stdio[2], child.stdio[spec.inputFd]] as [Readable, Readable, Writable];
    inputPipe.on('error', () => {});
    spec.feed(inputPipe);
    if (spec.script !== undefined) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(spec.script);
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
      pipeGrace = setTimeout(() => {
        outputPipe.destroy();
        errorPipe.destroy();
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
