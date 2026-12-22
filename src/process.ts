import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { Readable } from 'node:stream';

const MARKER = 'AGENTD_OWNER';
const PIPE_GRACE_MS = 1_000;

export const ownerEnv = (home: string, owner: string) => ({ [MARKER]: `${home}:${owner}` });

function ownedPids(home: string, owner: string | null): number[] {
  const isOwned = (variable: string) => (owner === null ? variable.startsWith(`${MARKER}=${home}:`) : variable === `${MARKER}=${home}:${owner}`);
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

export function killOwned(home: string, owner: string | null): number {
  let killed = 0;
  for (let round = 0; round < 10; round++) {
    const pids = ownedPids(home, owner);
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
export type Command = {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  home: string;
  owner: string;
  timeoutMs: number;
  captureBytes: number;
  signal: AbortSignal;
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

export function runCommand(command: Command): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.program, command.args, {
      cwd: command.cwd,
      env: { ...command.env, ...ownerEnv(command.home, command.owner) },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = capture(child.stdout, command.captureBytes);
    const stderr = capture(child.stderr, command.captureBytes);
    const killAll = () => {
      if (child.pid !== undefined) kill(-child.pid);
      killOwned(command.home, command.owner);
    };
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      killAll();
    }, command.timeoutMs);
    let pipeGrace: NodeJS.Timeout | undefined;
    const settle = () => {
      clearTimeout(timeout);
      clearTimeout(pipeGrace);
      command.signal.removeEventListener('abort', killAll);
    };
    if (command.signal.aborted) killAll();
    else command.signal.addEventListener('abort', killAll, { once: true });
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('exit', () => {
      settle();
      killAll();
      pipeGrace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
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
