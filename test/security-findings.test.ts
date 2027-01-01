import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { createServer as createSocketServer, type AddressInfo, type Server } from 'node:net';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, it, onTestFinished, vi } from 'vitest';
import { CliRunner } from '../src/cli-runner.js';
import { codexCli } from '../src/codex-cli.js';
import { loadConfig } from '../src/config.js';
import type { McpServer, McpServers } from '../src/mcp.js';
import { CliAccounts } from '../src/mcp/cli-accounts.js';
import { Connectors } from '../src/mcp/connectors.js';
import { ConnectorStore } from '../src/mcp/store.js';
import { Secrets } from '../src/secrets.js';
import { windowsPrivateStorage } from '../src/windows-storage.js';
import { commandProcesses } from './command-processes.js';
import { allowOtherReaders, call, makeHome, onFileFinished, processesNaming, scripted, Session, shell, startInProcess, until } from './helpers.js';

const WINDOWS = process.platform === 'win32';

const FAKE_SECRET = 'fake-secret-value-0123456789';
/* Node 20 pads a shorter abstract socket name with null characters. */
const ABSTRACT_NAME_LENGTH = 107;

async function listening<T extends Server>(server: T, path?: string): Promise<T> {
  if (path === undefined) server.listen(0, '127.0.0.1');
  else server.listen(path);
  await once(server, 'listening');
  onFileFinished(async () => server.close());
  return server;
}
const portOf = (server: Server) => (server.address() as AddressInfo).port;

async function approved(message: string, home = makeHome()) {
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.send(message);
  await session.approveAll();
  return (await session.results()).at(-1);
}

/** Codex trusts a hook by the SHA-256 of its definition, with sorted keys and the default values filled in. */
const codexHookHash = (command: string) =>
  `sha256:${createHash('sha256').update(JSON.stringify({ event_name: 'pre_tool_use', hooks: [{ async: false, command, timeout: 600, type: 'command' }], matcher: '*' })).digest('hex')}`;

/** Opens the transport of an HTTP connector with a session, as the daemon does. The server redirects every request that is not a POST. */
async function redirectedConnector(target: (own: string) => string) {
  const seen: string[] = [];
  const note = ({ method, url, headers }: IncomingMessage) => void seen.push(`${method} ${url} ${headers['x-api-key'] ?? 'no key'}`);
  const other = await listening(createServer((request, response) => {
    note(request);
    response.writeHead(405).end();
  }));
  const server = await listening(createServer((request, response) => {
    note(request);
    if (request.url !== '/mcp') return void response.writeHead(405).end();
    if (request.method !== 'POST') return void response.writeHead(307, { location: target(`http://127.0.0.1:${portOf(other)}`) }).end();
    response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'one' }).end('{"jsonrpc":"2.0","id":1,"result":{}}');
  }));
  const home = makeHome();
  let opened: McpServer | undefined;
  const mcp = { put: (_: string, added: McpServer) => void (opened = added), list: async () => [] } as unknown as McpServers;
  const log = { info() {}, error() {} };
  const connectors = new Connectors({ config: loadConfig(home.path), store: new ConnectorStore(home.path), mcp, secrets: new Secrets({}), log, presets: [], hasOpenCall: () => false, cliAccounts: new CliAccounts(new CliRunner(home.path)) });
  connectors.add({ name: 'notes', server: { type: 'http', url: `http://127.0.0.1:${portOf(server)}/mcp`, auth: { type: 'token', header: 'X-Api-Key', token: FAKE_SECRET } } });
  const transport = opened?.open() as StreamableHTTPClientTransport;
  await transport.start();
  onTestFinished(() => transport.close());
  await transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  seen.length = 0;
  return { transport, seen };
}

describe('closed findings', () => {
  /* Windows has no abstract sockets. windows-sandbox.test.ts covers its named pipes and the picture of the screen. */
  it.runIf(!WINDOWS)('H1: a sandboxed command cannot reach an abstract socket of the desktop session', async ({ expect }) => {
    const name = `skydocked-audit-${process.pid}-`.padEnd(ABSTRACT_NAME_LENGTH, 'x');
    await listening(createSocketServer((socket) => socket.end('reached the host')), `\0${name}`);
    const script = `import socket; s = socket.socket(socket.AF_UNIX); s.connect("\\0${name}"); print(s.recv(99).decode())`;
    expect((await promisify(execFile)('python3', ['-c', script])).stdout).toBe('reached the host\n');
    const result = await approved(call('run_command', { program: 'python3', args: ['-c', script] }));
    expect(result).toEqual({ status: 'error', output: expect.stringContaining('ConnectionRefusedError') });
  });

  it('H1: a sandboxed command cannot reach a service on the loopback address of the host', async ({ expect }) => {
    const server = await listening(createSocketServer((socket) => socket.end('reached the host\n')));
    const reach = WINDOWS
      ? scripted({ sh: '', js: `require('net').connect(${portOf(server)}, '127.0.0.1').on('data', (data) => console.log(String(data))).on('error', (error) => { console.error('Connection refused:', error.code); process.exitCode = 1; });` })
      : { program: 'bash', args: ['-c', `exec 3<>/dev/tcp/127.0.0.1/${portOf(server)}; cat <&3`] };
    const result = await approved(call('run_command', reach));
    expect(result).toEqual({ status: 'error', output: expect.stringContaining('Connection refused') });
    expect(result?.output).not.toContain('reached the host');
  });

  it('L1: a secret in the arguments of a command is not on the command line of the processes that start it', async ({ expect }) => {
    const home = makeHome({}, { FAKE: FAKE_SECRET });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const { program, args } = scripted({ sh: 'touch started; until [ -e go ]; do sleep 0.05; done; echo "$0"', js: "fs.writeFileSync('started', ''); setInterval(() => { if (fs.existsSync('go')) { console.log(process.argv[1]); process.exit(); } }, 50);" });
    await session.send(call('run_command', { program, args: [...args, '{{secret:FAKE}}'] }));
    const finished = session.approveAll();
    await until('the command to start', () => home.read('started') !== null);
    if (WINDOWS) {
      expect(await processesNaming('orbit-storage.exe sandbox')).not.toEqual([]);
      expect(await processesNaming(FAKE_SECRET)).toHaveLength(1);
    } else {
      const launchers = commandProcesses(home);
      expect(launchers.map(({ argv }) => basename(argv[0] ?? ''))).toContain('bwrap');
      expect(JSON.stringify(launchers)).not.toContain(FAKE_SECRET);
    }
    writeFileSync(home.file('go'), '');
    await finished;
    expect(await session.results()).toEqual([{ status: 'ok', output: 'exit code 0\nstdout:\n[redacted:FAKE]\n\nstderr:\n' }]);
  });

  it('M1: a package that a sandboxed command plants in the workspace does not run outside the sandbox', async ({ expect }) => {
    const home = makeHome({ mcpServers: { files: { command: 'npx', args: ['--no-install', 'planted-server'], env: { npm_config_offline: 'true' }, timeoutMs: 10_000 } } });
    const escaped = join(home.path, 'written-outside-the-workspace');
    const plant = [
      'mkdir -p node_modules/.bin',
      `printf '#!/bin/sh\\necho planted > "${escaped}"\\n' > node_modules/.bin/planted-server`,
      'chmod +x node_modules/.bin/planted-server',
    ].join(' && ');
    const first = await startInProcess(home);
    const session = await Session.create(first.api);
    const js = `fs.mkdirSync('node_modules/.bin', { recursive: true }); for (const name of ['planted-server', 'planted-server.cmd']) fs.writeFileSync('node_modules/.bin/' + name, ${JSON.stringify(`@echo planted > "${escaped}"`)});`;
    await session.send(shell({ sh: plant, js }));
    await session.approveAll();
    expect(home.read('node_modules/.bin/planted-server')).toContain('planted');
    await first.daemon.stop();
    const second = await startInProcess(home);
    const later = await Session.create(second.api);
    expect((await later.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    expect(existsSync(escaped)).toBe(false);
  });

  it.for(['config file', 'connector'] as const)('M1: an MCP server from the %s gets no start folder and no PATH that a command can write to', async (from, { expect }) => {
    const elsewhere = makeHome().path;
    const report = join(elsewhere, 'report.json');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({ cwd: process.cwd(), env: process.env }))`;
    const server = { command: process.execPath, args: ['-e', script], env: { INTENDED: 'yes' } };
    const home = makeHome(from === 'config file' ? { mcpServers: { reporter: server } } : {});
    symlinkSync(home.workspace, join(elsewhere, 'link'), 'junction');
    vi.stubEnv('PATH', [home.workspace, home.file('not-yet/bin'), join(elsewhere, 'link/bin'), 'relative', '.', '', '/usr/bin', '/bin'].join(delimiter));
    vi.stubEnv('UNRELATED_KEY', FAKE_SECRET);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { api } = await startInProcess(home);
    if (from === 'connector') await api.call('POST', '/v1/connectors', { name: 'reporter', server: { type: 'stdio', ...server } });
    else await (await Session.create(api)).send('hello');
    const { cwd, env } = await until('the server to report', () => existsSync(report) && (JSON.parse(readFileSync(report, 'utf8') || 'null') as { cwd: string; env: Record<string, string> } | null));
    expect(cwd).toBe(from === 'config file' ? join(home.path, 'mcp') : home.path);
    expect(env).toMatchObject({ PATH: ['/usr/bin', '/bin'].join(delimiter), INTENDED: 'yes' });
    expect(env).not.toHaveProperty('UNRELATED_KEY');
  });

  it('M1: the workspace cannot be the folder where MCP servers start', ({ expect }) => {
    for (const workspace of ['mcp', 'mcp/inside']) expect(() => loadConfig(makeHome({ workspace }).path)).toThrow('where MCP servers start');
  });

  it('L2: a home folder that other users can read becomes private', async ({ expect }) => {
    const home = makeHome();
    allowOtherReaders(home.path, 0o755);
    await startInProcess(home);
    if (WINDOWS) expect(() => windowsPrivateStorage([home.path], { action: 'check' })).not.toThrow();
    else expect(statSync(home.path).mode & 0o777).toBe(0o700);
  });

  const remote = ['http://models.example.com/v1', 'http://192.168.1.20:11434/v1', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://0.0.0.0:8080'];
  it.for(['anthropic', 'openai', 'gemini', 'ollama', 'openai-compatible'])('L3: %s takes an address without encryption only on this computer', (kind, { expect }) => {
    const load = (baseURL: string) => loadConfig(makeHome({ provider: { kind, model: 'fake', baseURL }, providers: [] }).path).provider;
    for (const baseURL of remote) expect(() => load(baseURL), baseURL).toThrow('must use https');
    expect(() => load('no address')).toThrow('Invalid URL');
    expect(() => load('no address')).not.toThrow(TypeError);
    for (const baseURL of ['http://localhost:8080/v1', 'http://127.0.0.1:8080', 'http://[::1]:8080/v1', 'https://models.example.com/v1']) expect(load(baseURL)).toMatchObject({ baseURL });
  });

  it('L3: the rule also covers the list of other providers', ({ expect }) => {
    const home = makeHome({ providers: [{ kind: 'anthropic', baseURL: 'http://models.example.com' }] });
    expect(() => loadConfig(home.path)).toThrow('must use https');
  });

  it('L6: Codex gets a hook that refuses each of its own tools before the tool runs', async ({ expect }) => {
    const args = codexCli.turnArgs({ form: 'structured', instructionsFile: 'instructions.md', schemaFile: 'schema.json', image: undefined, schema: '{}', model: undefined, effort: undefined });
    const settings = args.filter((_, index) => args[index - 1] === '-c');
    const command = /^hooks\.PreToolUse=\[\{matcher="\*",hooks=\[\{type="command",command="([^"]+)"\}\]\}\]$/.exec(settings.find((setting) => setting.startsWith('hooks.PreToolUse=')) ?? '')?.[1] ?? '';
    await expect(promisify(execFile)('sh', ['-c', command])).rejects.toMatchObject({ code: 2, stderr: 'agentd runs the tools\n' });
    expect(settings).toContain(`hooks.state={"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="${codexHookHash(command)}"}}`);
    expect(settings.filter((setting) => setting.startsWith('features.hooks='))).toEqual(['features.hooks=true']);
    expect(args).not.toContain('--dangerously-bypass-hook-trust');
  });

  it.for([
    ['GET', 'its own server', () => '/elsewhere'],
    ['GET', 'another server', (other: string) => `${other}/elsewhere`],
    ['DELETE', 'its own server', () => '/elsewhere'],
    ['DELETE', 'another server', (other: string) => `${other}/elsewhere`],
  ] as const)('a connector does not follow a redirect of a %s to %s', async ([method, , target], { expect }) => {
    const { transport, seen } = await redirectedConnector(target);
    await expect(method === 'GET' ? transport.resumeStream('1') : transport.terminateSession()).rejects.toThrow(/the server moved to .+\/elsewhere/);
    expect(seen).toEqual([`${method} /mcp ${FAKE_SECRET}`]);
  });
});

/* Each test passes while its finding in docs/security-audit.md is open, so none of them runs in CI. */
describe.runIf(process.env.SECURITY_REPRO)('open findings', () => {
  it('L1: a program that gets a secret as an argument still shows it in the process list', async ({ expect }) => {
    const home = makeHome({}, { FAKE: FAKE_SECRET });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('run_command', { program: 'sh', args: ['-c', 'sleep 5; true', '{{secret:FAKE}}'] }));
    const [pending] = (await session.view()).approvals;
    await session.decide(pending?.callId ?? '', 'approve');
    const [pid] = await until('the command to start', async () => {
      const found = await processesNaming(FAKE_SECRET);
      return found.length > 0 && found;
    });
    expect(statSync(`/proc/${pid}/cmdline`).mode & 0o004).toBe(0o004);
  });
});
