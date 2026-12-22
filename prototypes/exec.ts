import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { sandboxOptions } from '../src/sandbox.js';
import { machine, sleep, summarize, timed } from './stats.js';

type Outcome = { code: number | null; signal: string | null; stdout: string; timedOut: boolean };
type Runner = { run(command: string, timeoutMs: number): Promise<Outcome>; close(): void };

const env = { PATH: process.env.PATH ?? '', HOME: '/tmp' };
const home = mkdtempSync(join(tmpdir(), 'agentd-exec-'));
const workspace = join(home, 'workspace');
mkdirSync(workspace);

function killGroup(child: ChildProcess) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    return;
  }
}

function startShell(command: string) {
  return spawn('bash', ['-c', command], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

function startSandboxedShell(command: string) {
  const child = spawn('bwrap', ['--args', '3', '--', 'bash', '-c', command], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore', 'pipe'] });
  (child.stdio[3] as Writable).end(sandboxOptions({ home, workspace, cwd: workspace, env }));
  return child;
}

function perCall(start: (command: string) => ChildProcess): Runner {
  return {
    run(command, timeoutMs) {
      return new Promise((resolve) => {
        const child = start(command);
        let stdout = '';
        let timedOut = false;
        child.stdout?.on('data', (chunk) => (stdout += chunk));
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child);
        }, timeoutMs);
        child.on('close', (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal, stdout, timedOut });
        });
      });
    },
    close() {},
  };
}

function persistent(): Runner {
  let shell = open();
  function open() {
    return spawn('bash', ['--noprofile', '--norc'], { env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  }
  return {
    run(command, timeoutMs) {
      if (shell.exitCode !== null || shell.signalCode !== null) shell = open();
      const current = shell;
      const marker = `__done_${randomUUID()}__`;
      return new Promise((resolve) => {
        let stdout = '';
        const finish = (outcome: Omit<Outcome, 'stdout'>, text: string) => {
          clearTimeout(timer);
          current.stdout.off('data', onData);
          current.off('exit', onExit);
          resolve({ ...outcome, stdout: text });
        };
        const onData = (chunk: Buffer) => {
          stdout += chunk;
          const match = new RegExp(`${marker} (\\d+)\\n`).exec(stdout);
          if (match) finish({ code: Number(match[1]), signal: null, timedOut: false }, stdout.slice(0, match.index));
        };
        const onExit = (code: number | null, signal: string | null) => finish({ code, signal, timedOut: false }, stdout);
        const timer = setTimeout(() => {
          killGroup(current);
          finish({ code: null, signal: 'SIGKILL', timedOut: true }, stdout);
        }, timeoutMs);
        current.stdout.on('data', onData);
        current.on('exit', onExit);
        const quoted = `'${command.replaceAll("'", `'\\''`)}'`;
        current.stdin.write(`eval ${quoted} </dev/null\nprintf '%s %d\\n' '${marker}' "$?"\n`);
      });
    },
    close() {
      killGroup(shell);
    },
  };
}

function survivors(tag: string): number {
  return readdirSync('/proc').filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim() === `sleep ${tag}`;
    } catch {
      return false;
    }
  }).length;
}

const exitCases: { name: string; command: string; expected: number | 'signal'; next?: string }[] = [
  { name: 'success', command: 'true', expected: 0 },
  { name: 'failure', command: 'false', expected: 1 },
  { name: 'subshell exit 42', command: '(exit 42)', expected: 42 },
  { name: 'exit 3', command: 'exit 3', expected: 3 },
  { name: 'no trailing newline', command: 'printf hi; (exit 7)', expected: 7 },
  { name: 'missing program', command: 'definitely-not-a-program', expected: 127 },
  { name: 'reads stdin', command: 'cat', expected: 0 },
  { name: 'unterminated quote', command: 'echo "oops', expected: 2 },
  { name: 'shell killed', command: 'kill -9 $$', expected: 'signal' },
  { name: 'set -e then false', command: 'set -e; false', expected: 1 },
];

async function exitCodes(make: () => Runner) {
  const wrong: string[] = [];
  const poisoned: string[] = [];
  for (const test of exitCases) {
    const runner = make();
    const got = await runner.run(test.command, 1000);
    const right = test.expected === 'signal' ? (got.signal !== null || got.code === 137) && !got.timedOut : got.code === test.expected;
    if (!right) wrong.push(`${test.name}: code=${got.code} signal=${got.signal} timedOut=${got.timedOut}`);
    const after = await runner.run('echo ok', 1000);
    if (after.code !== 0 || after.stdout !== 'ok\n') poisoned.push(test.name);
    runner.close();
  }
  const leaky = make();
  await leaky.run('cd /; export LEAK=1', 1000);
  const state = await leaky.run('echo "$PWD:$LEAK"', 1000);
  leaky.close();
  return { correct: `${exitCases.length - wrong.length}/${exitCases.length}`, wrong, poisoned, stateLeaksToNextCall: state.stdout.trim().endsWith(':1') };
}

async function cleanup(make: () => Runner, wrap: (sleeper: string) => string, rounds: number) {
  let left = 0;
  const overrun: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const tag = `31${Math.floor(Math.random() * 1e6)}`;
    const runner = make();
    const { ms } = await timed(() => runner.run(wrap(tag), 200));
    overrun.push(ms - 200);
    await sleep(50);
    left += survivors(tag);
    runner.close();
    spawn('pkill', ['-KILL', '-f', `^sleep ${tag}$`]);
  }
  return { survivors: left, rounds, overrun: summarize(overrun) };
}

const start = machine();
const runners = {
  perCall: () => perCall(startShell),
  sandboxed: () => perCall(startSandboxedShell),
  persistent,
};
type Side = keyof typeof runners;
const sides = Object.keys(runners) as Side[];

async function forEachSide<T>(measure: (make: () => Runner) => Promise<T>) {
  const results: Partial<Record<Side, T>> = {};
  for (const side of sides) results[side] = await measure(runners[side]);
  return results;
}

const open = { perCall: runners.perCall(), sandboxed: runners.sandboxed(), persistent: runners.persistent() };
const latency: Record<Side, number[]> = { perCall: [], sandboxed: [], persistent: [] };
let badOutput = 0;
for (let i = 0; i < 520; i++) {
  for (let turn = 0; turn < sides.length; turn++) {
    const side = sides[(i + turn) % sides.length] as Side;
    const { ms, value } = await timed(() => open[side].run(`echo ${i}`, 5000));
    if (value.stdout !== `${i}\n` || value.code !== 0) badOutput++;
    if (i >= 20) latency[side].push(ms);
  }
}
open.persistent.close();

console.log(
  JSON.stringify(
    {
      machine: start,
      latency: {
        perCall: summarize(latency.perCall),
        sandboxed: summarize(latency.sandboxed),
        persistent: summarize(latency.persistent),
        badOutput,
      },
      exitCodes: await forEachSide(exitCodes),
      timeoutCleanup: {
        background: await forEachSide((make) => cleanup(make, (t) => `sleep ${t} & sleep ${t}`, 5)),
        setsid: await forEachSide((make) => cleanup(make, (t) => `setsid sleep ${t} >/dev/null & sleep ${t}`, 5)),
      },
    },
    null,
    2,
  ),
);
rmSync(home, { recursive: true });
process.exit(0);
