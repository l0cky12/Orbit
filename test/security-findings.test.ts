import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocketServer, type AddressInfo, type Server } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { call, makeHome, onFileFinished, processesNaming, runCli, Session, shell, startInProcess, until, type Home } from './helpers.js';

const FAKE_TOKEN = 'fake-daemon-token-0123456789';
const FAKE_SECRET = 'fake-secret-value-0123456789';

async function listening<T extends Server>(server: T, path?: string): Promise<T> {
  if (path === undefined) server.listen(0, '127.0.0.1');
  else server.listen(path);
  await once(server, 'listening');
  onFileFinished(async () => server.close());
  return server;
}
const portOf = (server: Server) => (server.address() as AddressInfo).port;

function commandProcesses(home: Home): string[] {
  return readdirSync('/proc').filter((entry) => {
    try {
      return /^\d+$/.test(entry) && readFileSync(`/proc/${entry}/environ`, 'utf8').includes(`AGENTD_OWNER=${home.path}:command`);
    } catch {
      return false;
    }
  });
}

async function approved(message: string, home = makeHome()) {
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.send(message);
  await session.approveAll();
  return (await session.results()).at(-1);
}

describe('closed findings', () => {
  it('H1: a sandboxed command cannot reach an abstract socket of the desktop session', async ({ expect }) => {
    const name = `orbit-audit-${process.pid}-`.padEnd(107, 'x');
    await listening(createSocketServer((socket) => socket.end('reached the host')), `\0${name}`);
    const script = `import socket; s = socket.socket(socket.AF_UNIX); s.connect("\\0${name}"); print(s.recv(99).decode())`;
    expect((await promisify(execFile)('python3', ['-c', script])).stdout).toBe('reached the host\n');
    const result = await approved(call('run_command', { program: 'python3', args: ['-c', script] }));
    expect(result).toEqual({ status: 'error', output: expect.stringContaining('ConnectionRefusedError') });
  });

  it('H1: a sandboxed command cannot reach a service on the loopback address of the host', async ({ expect }) => {
    const server = await listening(createSocketServer((socket) => socket.end('reached the host\n')));
    const script = `exec 3<>/dev/tcp/127.0.0.1/${portOf(server)}; cat <&3`;
    const result = await approved(call('run_command', { program: 'bash', args: ['-c', script] }));
    expect(result).toEqual({ status: 'error', output: expect.stringContaining('Connection refused') });
  });

  it('L1: a secret in the arguments of a command is not on the command line of the processes that start it', async ({ expect }) => {
    const home = makeHome({}, { FAKE: FAKE_SECRET });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('run_command', { program: 'sh', args: ['-c', 'touch started; until [ -e go ]; do sleep 0.05; done; echo "$0"', '{{secret:FAKE}}'] }));
    const finished = session.approveAll();
    await until('the command to start', () => home.read('started') !== null);
    const launchers = commandProcesses(home);
    expect(launchers.length).toBeGreaterThan(0);
    for (const pid of launchers) expect(readFileSync(`/proc/${pid}/cmdline`, 'utf8')).not.toContain(FAKE_SECRET);
    writeFileSync(home.file('go'), '');
    await finished;
    expect(await session.results()).toEqual([{ status: 'ok', output: 'exit code 0\nstdout:\n[redacted:FAKE]\n\nstderr:\n' }]);
  });
});

/* Each test passes while its finding in docs/security-audit.md is open, so none of them runs in CI. */
describe.runIf(process.env.SECURITY_REPRO)('open findings', () => {
  it('H2: agentctl gives the daemon token to whatever listens on a stale port', async ({ expect }) => {
    const seen: Array<string | undefined> = [];
    const squatter = await listening(
      createServer((request, response) => {
        seen.push(request.headers.authorization);
        response.end('{"sessions":[]}');
      }),
    );
    const home = makeHome();
    writeFileSync(join(home.path, 'token'), FAKE_TOKEN, { mode: 0o600 });
    writeFileSync(join(home.path, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${portOf(squatter)}` }));
    await runCli(home, 'sessions');
    expect(seen).toEqual([`Bearer ${FAKE_TOKEN}`]);
  });

  it('M1: a package that a sandboxed command plants in the workspace runs outside the sandbox', async ({ expect }) => {
    const home = makeHome({ mcpServers: { files: { command: 'npx', args: ['--no-install', 'planted-server'], timeoutMs: 10_000 } } });
    const escaped = join(home.path, 'written-outside-the-workspace');
    const plant = [
      'mkdir -p node_modules/.bin',
      `printf '#!/bin/sh\\necho planted > "${escaped}"\\n' > node_modules/.bin/planted-server`,
      'chmod +x node_modules/.bin/planted-server',
    ].join(' && ');
    const first = await startInProcess(home);
    const session = await Session.create(first.api);
    await session.send(shell(plant));
    await session.approveAll();
    await first.daemon.stop();
    const second = await startInProcess(home);
    const later = await Session.create(second.api);
    await later.send('hello');
    expect(await until('the planted program to run', () => existsSync(escaped))).toBe(true);
  });

  it('L1: a program that gets a secret as an argument still shows it in the process list', async ({ expect }) => {
    const home = makeHome({}, { FAKE: FAKE_SECRET });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('run_command', { program: 'sh', args: ['-c', 'sleep 5; true', '{{secret:FAKE}}'] }));
    const [pending] = (await session.view()).approvals;
    await session.decide(pending?.callId ?? '', 'approve');
    const [pid] = await until('the command to start', () => {
      const found = processesNaming(FAKE_SECRET);
      return found.length > 0 && found;
    });
    expect(statSync(`/proc/${pid}/cmdline`).mode & 0o004).toBe(0o004);
  });

  it('L2: a home folder that other users can read is accepted', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace, { mode: 0o755 });
    chmodSync(home.path, 0o755);
    await startInProcess(home);
    expect(statSync(home.path).mode & 0o077).toBe(0o055);
  });

  it('L3: a provider address without encryption is accepted for a remote host', ({ expect }) => {
    const home = makeHome({ provider: { kind: 'openai', model: 'fake', baseURL: 'http://models.example.com/v1' } });
    expect(loadConfig(home.path).provider).toMatchObject({ baseURL: 'http://models.example.com/v1' });
  });
});
