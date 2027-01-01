import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, describe, it, vi } from 'vitest';
import { runCommand, sandboxProblem, type Command } from '../src/process.js';
import { LIMITED_SCOPE, sandboxOptions } from '../src/sandbox.js';
import { commandProcesses } from './command-processes.js';
import { makeHome, onFileFinished, type Home } from './helpers.js';

/* windows-sandbox.test.ts checks the same promises for the sandbox of Windows. */
const LINUX = process.platform !== 'win32';
const PATH = '/usr/bin:/bin';
/* Node 20 pads a shorter abstract socket name with null characters. */
const ABSTRACT_NAME_LENGTH = 107;

function hasUserSession(): boolean {
  try {
    const [file = '', ...args] = LIMITED_SCOPE;
    execFileSync(file, [...args, 'true'], { stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

async function run(home: Home, program: string, args: string[], more: Partial<Command> = {}) {
  mkdirSync(home.workspace, { recursive: true });
  const { outcome, stdout, stderr } = await runCommand({
    ...{ program, args, home: home.path, workspace: home.workspace, cwd: home.workspace, env: { PATH } },
    ...{ timeoutMs: 20_000, captureBytes: 4_000_000, signal: new AbortController().signal },
    ...more,
  });
  return { outcome, stdout: stdout.bytes.toString(), stderr: stderr.bytes.toString() };
}

function stubSystemdRun(home: Home, script: string) {
  const folder = join(home.path, 'stubs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'systemd-run'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(folder, 'systemd-run'), 0o755);
  vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH ?? PATH}`);
}

afterEach(() => void vi.unstubAllEnvs());

const succeeded = { kind: 'exited', code: 0 };

describe.runIf(LINUX)('the network of a command', () => {
  const socketName = `skydocked-network-${process.pid}-`.padEnd(ABSTRACT_NAME_LENGTH, 'x');
  const reachAbstract = `import socket; s = socket.socket(socket.AF_UNIX); s.connect("\\0${socketName}"); print(s.recv(99).decode())`;
  const interfaces = (devices: string) => devices.split('\n').slice(2).flatMap((line) => line.split(':')[0]?.trim() || []);

  async function hostServices(): Promise<{ port: number }> {
    const [tcp, abstract] = [0, 1].map(() => createServer((socket) => socket.end('reached the host')));
    if (!tcp || !abstract) throw new Error('no servers');
    tcp.listen(0, '127.0.0.1');
    abstract.listen(`\0${socketName}`);
    await Promise.all([once(tcp, 'listening'), once(abstract, 'listening')]);
    onFileFinished(async () => [tcp, abstract].forEach((server) => server.close()));
    return { port: (tcp.address() as AddressInfo).port };
  }

  it('is off unless the caller asks for it', async ({ expect }) => {
    const home = makeHome();
    const { port } = await hostServices();
    const reachLoopback = `exec 3<>/dev/tcp/127.0.0.1/${port}; cat <&3`;

    expect(interfaces((await run(home, 'cat', ['/proc/net/dev'])).stdout)).toEqual(['lo']);
    expect((await run(home, 'bash', ['-c', reachLoopback])).stderr).toContain('Connection refused');
    expect((await run(home, 'python3', ['-c', reachAbstract])).stderr).toContain('ConnectionRefusedError');

    const network = { network: true };
    expect(interfaces((await run(home, 'cat', ['/proc/net/dev'], network)).stdout)).toEqual(interfaces(readFileSync('/proc/net/dev', 'utf8')));
    expect(await run(home, 'bash', ['-c', reachLoopback], network)).toMatchObject({ outcome: succeeded, stdout: 'reached the host' });
    expect(await run(home, 'python3', ['-c', reachAbstract], network)).toMatchObject({ outcome: succeeded, stdout: 'reached the host\n' });
  });

  it.for([undefined, '/tmp/proxy.sock'])('only shares a requested network without a proxy (%s)', (proxySocket, { expect }) => {
    const sandbox = { home: '/h', workspace: '/h/w', cwd: '/h/w', env: {}, ...(proxySocket && { proxySocket }) };
    const optionsOf = (network?: boolean) => sandboxOptions({ ...sandbox, ...(network === undefined ? {} : { network }) }).split('\0');
    expect(optionsOf()).toEqual(optionsOf(false));
    const shared = optionsOf(false).filter((option) => option !== '--unshare-net');
    expect(optionsOf(true)).toEqual(proxySocket ? optionsOf(false) : shared);
    expect(optionsOf()).toContain('--unshare-net');
  });
});

describe('the arguments of a command', () => {
  it.runIf(LINUX)('arrive unchanged', async ({ expect }) => {
    const args = ['', ' ', "it's", '"', '\\', '\\0', '$HOME `id` $(id)', '*', '-n', 'a\nb\r\n', '\u0001\u0081\u0088 \u20ac \u{1f600}', "'\\''", '</dev/null', '#', ';'];
    const { outcome, stdout } = await run(makeHome(), 'printf', ['%s\\0', ...args]);
    expect(outcome).toEqual(succeeded);
    expect(stdout.split('\0').slice(0, -1)).toEqual(args);
  });

  it.runIf(LINUX)('can be many and long', async ({ expect }) => {
    const args = [...Array.from({ length: 9_000 }, () => 'x'.repeat(100)), 'y'.repeat(130_000)];
    const { outcome, stdout } = await run(makeHome(), 'printf', ['%s', ...args]);
    expect(outcome).toEqual(succeeded);
    expect(stdout).toBe(args.join(''));
  });

  it('cannot contain a null character', async ({ expect }) => {
    await expect(run(makeHome(), 'echo', ['a\0b'])).rejects.toThrow('the program or an argument contains a null character');
  });

  it('do not turn the name of the program into an option of the shell', async ({ expect }) => {
    await expect(run(makeHome(), '-c', ['true'])).rejects.toThrow('the name of a program cannot start with "-"');
  });

  it.runIf(LINUX)('leave the input of the program empty', async ({ expect }) => {
    expect(await run(makeHome(), 'cat', [])).toEqual({ outcome: succeeded, stdout: '', stderr: '' });
  });
});

describe('the environment of a command', () => {
  it.runIf(LINUX)('arrives unchanged', async ({ expect }) => {
    const env = { PATH, PWD: '/elsewhere', EMPTY: '', QUOTED: `it's "$HOME" \`id\`\n#;` };
    const { stdout } = await run(makeHome(), 'env', ['-0'], { env });
    expect(stdout.split('\0')).toEqual(expect.arrayContaining(Object.entries(env).map(([name, value]) => `${name}=${value}`)));
  });

  it.runIf(LINUX)('cannot have a name that a shell does not accept', async ({ expect }) => {
    await expect(run(makeHome(), 'true', [], { env: { PATH, 'a.b': '1' } })).rejects.toThrow('a shell cannot set the environment variable "a.b"');
  });
});

describe.runIf(LINUX)('a command that stops before its sandbox is ready', () => {
  const untilStarted = (home: Home) => vi.waitUntil(() => existsSync(join(home.path, 'launching')), { timeout: 10_000 });
  const slowLaunch = (home: Home) =>
    stubSystemdRun(home, `touch '${join(home.path, 'launching')}'\nwhile [ ! -e '${join(home.path, 'go')}' ]; do sleep 0.05; done\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"`);

  it('does not run after its deadline', async ({ expect }) => {
    const home = makeHome();
    slowLaunch(home);
    expect((await run(home, 'touch', ['ran'], { timeoutMs: 300 })).outcome).toEqual({ kind: 'timed_out' });
    expect(existsSync(home.file('ran'))).toBe(false);
  });

  it('does not run after the caller stops it', async ({ expect }) => {
    const home = makeHome();
    slowLaunch(home);
    const stop = new AbortController();
    const running = run(home, 'touch', ['ran'], { signal: stop.signal });
    await untilStarted(home);
    stop.abort();
    expect((await running).outcome).toEqual({ kind: 'killed', signal: 'SIGKILL' });
    expect(existsSync(home.file('ran'))).toBe(false);
  });

  it('does not run after agentd dies', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace, { recursive: true });
    slowLaunch(home);
    const command = { program: 'touch', args: ['ran'], home: home.path, workspace: home.workspace, cwd: home.workspace, env: { PATH }, timeoutMs: 20_000, captureBytes: 1_000 };
    const script = `import { runCommand } from ${JSON.stringify(resolve('dist/process.js'))}; await runCommand({ ...${JSON.stringify(command)}, signal: new AbortController().signal });`;
    const agentd = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
    try {
      await untilStarted(home);
      expect(commandProcesses(home)).not.toEqual([]);
      agentd.kill('SIGKILL');
      await once(agentd, 'exit');
    } finally {
      agentd.kill('SIGKILL');
      writeFileSync(join(home.path, 'go'), '');
    }
    await vi.waitUntil(() => commandProcesses(home).length === 0, { timeout: 10_000 });
    expect(existsSync(home.file('ran'))).toBe(false);
  });
});

describe.runIf(LINUX)('a launcher that fails but leaves a process behind', () => {
  function failLeavingOpen(home: Home, closed: string): () => boolean {
    const pidFile = join(home.path, 'left-behind');
    stubSystemdRun(home, `PATH=${PATH}\nsetsid sh -c 'echo $$ > "${pidFile}"; exec sleep 30' ${closed} &\nwhile [ ! -s '${pidFile}' ]; do sleep 0.02; done\necho 'setup failed' >&2\nexit 1`);
    const signal = (name: NodeJS.Signals | 0) => {
      try {
        return process.kill(Number(readFileSync(pidFile, 'utf8')), name);
      } catch {
        return false;
      }
    };
    onFileFinished(async () => void signal('SIGKILL'));
    return () => signal(0);
  }

  it('does not delay the command by keeping the options open', async ({ expect }) => {
    const home = makeHome();
    const isRunning = failLeavingOpen(home, '<&- >&- 2>&- 4>&-');
    expect(await run(home, 'echo', ['done'])).toEqual({ outcome: succeeded, stdout: 'done\n', stderr: '' });
    expect(isRunning()).toBe(true);
  });

  it('does not make the fallback start after the deadline', async ({ expect }) => {
    const home = makeHome();
    failLeavingOpen(home, '<&- 2>&- 3<&- 4>&-');
    const withoutBubblewrap = join(home.path, 'stubs');
    vi.stubEnv('PATH', withoutBubblewrap);
    expect(await run(home, 'true', [], { timeoutMs: 500 })).toEqual({ outcome: { kind: 'timed_out' }, stdout: '', stderr: 'setup failed\n' });
  });
});

describe.runIf(LINUX)('the limits of a command', () => {
  it.runIf(hasUserSession())('come from a systemd scope', async ({ expect }) => {
    const home = makeHome();
    const running = run(home, 'sh', ['-c', 'cat /proc/self/cgroup > cgroup; touch started; until [ -e go ]; do sleep 0.05; done']);
    await vi.waitUntil(() => existsSync(home.file('started')), { timeout: 10_000 });
    const scope = /\/(run-[^/\n]+\.scope)$/m.exec(home.read('cgroup') ?? '')?.[1] ?? '';
    const properties = execFileSync('systemctl', ['--user', 'show', scope, '-p', 'MemoryMax,MemorySwapMax,TasksMax,Description']).toString();
    writeFileSync(home.file('go'), '');
    expect((await running).outcome).toEqual(succeeded);
    expect(properties).toMatch(/^MemoryMax=\d+$/m);
    expect(properties).toMatch(/^MemorySwapMax=0$/m);
    expect(properties).toMatch(/^TasksMax=1024$/m);
    expect(properties).not.toContain('started');
  });

  it.for([true, false])('are asked of systemd-run regardless of network access (%s)', async (network, { expect }) => {
    const home = makeHome();
    const log = join(home.path, 'systemd-run.log');
    stubSystemdRun(home, `echo "$*" >> '${log}'\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"`);
    expect(await run(home, 'echo', ['an-argument'], { network })).toEqual({ outcome: succeeded, stdout: 'an-argument\n', stderr: '' });
    const limits = '--user --scope --quiet --collect --property MemoryMax=50% --property MemorySwapMax=0 --property TasksMax=1024 --';
    expect(readFileSync(log, 'utf8')).toBe(`${limits} bwrap --args 3 -- /bin/sh\n`);
  });

  it.for([
    ['systemd-run fails', (home: Home) => stubSystemdRun(home, 'echo "Failed to connect to bus" >&2; exit 1')],
    ['there is no user session', () => ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].forEach((name) => vi.stubEnv(name, undefined))],
  ] as const)('are left out when %s', async ([, breakSystemd], { expect }) => {
    const home = makeHome();
    breakSystemd(home);
    expect(await run(home, 'sh', ['-c', 'ls -A ..; cat /proc/net/dev | grep -c :'])).toEqual({ outcome: succeeded, stdout: 'workspace\n1\n', stderr: '' });
    expect(await sandboxProblem(home.path, home.workspace)).toBeNull();
  });

  it('are left out when systemd-run hangs', async ({ expect }) => {
    const home = makeHome();
    stubSystemdRun(home, 'exec sleep 60');
    expect(await run(home, 'echo', ['done'])).toEqual({ outcome: succeeded, stdout: 'done\n', stderr: '' });
  });

  it('do not hide that bubblewrap is missing', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace);
    vi.stubEnv('PATH', '/nonexistent');
    expect(await sandboxProblem(home.path, home.workspace)).toContain('ENOENT');
  });
});
