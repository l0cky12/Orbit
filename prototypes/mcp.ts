import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { machine, sleep, summarize, timed } from './stats.js';

const serverPath = new URL('../node_modules/@modelcontextprotocol/server-everything/dist/index.js', import.meta.url).pathname;

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => probe.once('listening', resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

const startupTimeout = Number(process.env.MCP_STARTUP_TIMEOUT_MS ?? 10_000);
if (!Number.isSafeInteger(startupTimeout) || startupTimeout <= 0 || startupTimeout > 2_147_483_647) {
  throw new Error('MCP_STARTUP_TIMEOUT_MS must be a positive 32-bit integer');
}

const clients = new Set<Client>();
const servers = new Set<ReturnType<typeof startHttpServer>>();

function newClient() {
  const client = new Client({ name: 'prototype', version: '0.0.0' });
  clients.add(client);
  client.onclose = () => clients.delete(client);
  return client;
}

const echo = (client: Client, message: string) => client.callTool({ name: 'echo', arguments: { message } }, undefined, { timeout: 5000 });

async function openStdio() {
  const client = newClient();
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath, 'stdio'], stderr: 'ignore' });
  await client.connect(transport);
  await client.listTools();
  return { client, pid: transport.pid };
}

function startHttpServer(port: number) {
  const child = spawn(process.execPath, [serverPath, 'streamableHttp'], { env: { PATH: process.env.PATH, PORT: String(port) }, stdio: 'ignore' });
  // Observe exit immediately, even between the cold and warm connections.
  const stopped = new Promise<string>((resolve) => {
    child.once('error', (error) => resolve(`child error: ${error.message}`));
    child.once('exit', (code, signal) => resolve(`child exited with ${signal ?? `code ${code}`}`));
  });
  const server = {
    stopped,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await stopped;
      servers.delete(server);
    },
  };
  servers.add(server);
  return server;
}

async function connectWhenUp(port: number, server: ReturnType<typeof startHttpServer>) {
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  let stage = 'connect';
  let lastError: unknown;
  let timer: NodeJS.Timeout | undefined;
  const failure = new Promise<never>((_, reject) => {
    const fail = (why: string) => reject(new Error(`MCP HTTP ${url} ${stage}: ${why}${lastError ? `; last error: ${String(lastError)}` : ''}`));
    timer = setTimeout(() => fail(`startup timed out after ${startupTimeout} ms`), startupTimeout);
    void server.stopped.then(fail);
  });

  // Race the whole retry loop, including requests already waiting on the server.
  let cancelled = false;
  async function attempts() {
    while (!cancelled) {
      const client = newClient();
      try {
        stage = 'connect';
        await client.connect(new StreamableHTTPClientTransport(url));
        stage = 'listTools';
        await client.listTools();
        return client;
      } catch (error) {
        lastError = error;
        await client.close();
        if (!cancelled) await sleep(5);
      }
    }
    throw new Error('MCP startup cancelled');
  }
  try {
    return await Promise.race([attempts(), failure]);
  } finally {
    cancelled = true;
    clearTimeout(timer);
  }
}

async function settle(work: Promise<unknown>) {
  const { ms, value } = await timed(() => work.then(() => 'ok', (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 160)));
  return { ms: Math.round(ms), result: value };
}

const longCall = (client: Client) => client.callTool({ name: 'trigger-long-running-operation', arguments: { duration: 10, steps: 5 } }, undefined, { timeout: 5000 });

try {
  const start = machine();
  const startup = { stdio: [] as number[], httpColdServer: [] as number[], httpWarmServer: [] as number[] };
  const port = await freePort();
  for (let i = 0; i < 7; i++) {
    const stdio = await timed(openStdio);
    startup.stdio.push(stdio.ms);
    await stdio.value.client.close();
    const cold = await timed(async () => {
      const server = startHttpServer(port);
      return { server, client: await connectWhenUp(port, server) };
    });
    startup.httpColdServer.push(cold.ms);
    const warm = await timed(() => connectWhenUp(port, cold.value.server));
    startup.httpWarmServer.push(warm.ms);
    await cold.value.client.close();
    await warm.value.close();
    await cold.value.server.stop();
  }

  const stdio = await openStdio();
  let httpServer = startHttpServer(port);
  const http = await connectWhenUp(port, httpServer);
  const calls = { stdio: [] as number[], http: [] as number[] };
  let badEchoes = 0;
  for (let i = 0; i < 320; i++) {
    const sides = i % 2 ? (['stdio', 'http'] as const) : (['http', 'stdio'] as const);
    for (const side of sides) {
      const { ms, value } = await timed(() => echo(side === 'stdio' ? stdio.client : http, `m${i}`));
      if (!JSON.stringify(value).includes(`m${i}`)) badEchoes++;
      if (i >= 20) calls[side].push(ms);
    }
  }

  let stdioCloseEvent = false;
  let httpCloseEvent = false;
  stdio.client.onclose = () => (stdioCloseEvent = true);
  http.onclose = () => (httpCloseEvent = true);

  const stdioInFlight = settle(longCall(stdio.client));
  const httpInFlight = settle(longCall(http));
  await sleep(300);
  if (stdio.pid) process.kill(stdio.pid, 'SIGKILL');
  await httpServer.stop();
  const inFlight = { stdio: await stdioInFlight, http: await httpInFlight };
  const whileDown = { stdio: await settle(echo(stdio.client, 'x')), http: await settle(echo(http, 'x')) };
  httpServer = startHttpServer(port);
  const probe = await connectWhenUp(port, httpServer);
  const sameClientAfterRestart = { stdio: await settle(echo(stdio.client, 'x')), http: await settle(echo(http, 'x')) };
  const freshStdio = await timed(openStdio);
  const freshHttp = await timed(() => connectWhenUp(port, httpServer));
  await Promise.all([probe.close(), freshHttp.value.close(), freshStdio.value.client.close()]);
  await httpServer.stop();

  console.log(
    JSON.stringify(
      {
        machine: start,
        server: '@modelcontextprotocol/server-everything 1.0.0',
        startup: { stdio: summarize(startup.stdio), httpColdServer: summarize(startup.httpColdServer), httpWarmServer: summarize(startup.httpWarmServer) },
        callLatency: { stdio: summarize(calls.stdio), http: summarize(calls.http), badEchoes },
        serverKilledMidCall: { inFlight, closeEvent: { stdio: stdioCloseEvent, http: httpCloseEvent }, whileDown, sameClientAfterRestart },
        freshClientAfterRestartMs: { stdio: Math.round(freshStdio.ms), http: Math.round(freshHttp.ms) },
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.allSettled([...servers].map((server) => server.stop()));
  await Promise.allSettled([...clients].map((client) => client.close()));
}
process.exit(0);
