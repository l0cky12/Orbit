import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { it } from 'vitest';
import { isBrowsable, startPublicProxy } from '../src/browser/proxy.js';
import { ApiClient } from '../src/client.js';
import { homeRouteFor } from '../src/home-route.js';
import { forwardHome } from '../src/home/gateway.js';
import { listen } from '../src/http.js';
import { runCommand } from '../src/process.js';
import { makeHome, onFileFinished, startInProcess, until, type Home } from './helpers.js';

// Managed cloud commands use a Unix socket and a Linux network namespace.
const LINUX = process.platform === 'linux';

function throughProxy(proxy: string, url: string, body?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const upstream = request(proxy, {
      path: url,
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-length': Buffer.byteLength(body) } : {},
    }, (response) => void text(response).then(resolve, reject));
    upstream.once('error', reject);
    upstream.end(body);
  });
}

function runWithProxy(home: Home, proxySocket: string, program: string, args: string[]) {
  return runCommand({
    program,
    args,
    home: home.path,
    workspace: home.workspace,
    cwd: home.workspace,
    env: { PATH: '/usr/bin:/bin' },
    network: true,
    proxySocket,
    timeoutMs: 20_000,
    captureBytes: 4096,
    signal: new AbortController().signal,
  });
}

it.runIf(LINUX)('stops a routed write on disconnect and uses direct egress for subsequent connections', async ({ expect }) => {
  const home = makeHome();
  const { daemon } = await startInProcess(home, undefined, { managedAccountId: randomUUID() });
  const current = homeRouteFor(daemon.config.home)!;
  const managed = createServer((incoming, outgoing) => {
    void forwardHome(new ApiClient(daemon.url, daemon.token), incoming, outgoing, { managed: true, cli: false }).catch(() => outgoing.destroy());
  });
  const gateway = await listen(managed, 0);
  onFileFinished(async () => { managed.closeAllConnections(); managed.close(); });
  const paths = `${gateway}/v1/home/egress/${randomUUID()}`;
  const local = createServer((incoming, outgoing) => {
    if (incoming.method !== 'GET') {
      throw new Error('A disconnected write must not be replayed');
    }
    outgoing.end('from-cloud');
  });
  const offlineUrl = await listen(local, 0);
  onFileFinished(async () => { local.close(); });
  const proxy = await startPublicProxy(() => true, current.dial);
  onFileFinished(async () => proxy.close());

  expect(current.active()).toBe('direct');
  expect((await fetch(`${paths}/next`)).status).toBe(204);
  expect((await fetch(`${daemon.url}/v1/home/egress/${randomUUID()}/next`)).status).toBe(401);
  writeFileSync(join(daemon.config.home, 'permissions.json'), JSON.stringify({ routeThroughComputer: true }));

  const firstPoll = fetch(`${paths}/next`);
  await until('home route', () => current.active() === 'home');
  const first = throughProxy(proxy.url, 'http://example.com/');
  const { id: firstId, host, port } = (await (await firstPoll).json()) as { id: string; host: string; port: number };
  expect({ host, port }).toEqual({ host: 'example.com', port: 80 });
  const firstDown = await fetch(`${paths}/${firstId}`);
  expect(new TextDecoder().decode((await firstDown.body!.getReader().read()).value)).toMatch(/^GET \/ HTTP\/1.1/);
  const firstUpload = fetch(`${paths}/${firstId}`, {
    method: 'POST',
    body: 'HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nfrom-home',
  });
  expect(await first).toBe('from-home');
  await firstUpload;

  const commandProxy = await startPublicProxy(() => true, current.dial, join(home.path, 'test-egress.sock'));
  onFileFinished(async () => commandProxy.close());
  const nextPoll = fetch(`${paths}/next`);
  const running = runWithProxy(home, commandProxy.url, '/bin/sh', [
    '-c',
    'curl -fsS -d purchase=example "$1" || curl -fsS "$1"',
    'test',
    offlineUrl,
  ]);
  const { id } = (await (await nextPoll).json()) as { id: string };
  const downstream = await fetch(`${paths}/${id}`);
  const reader = downstream.body!.getReader();
  let sent = '';
  while (!sent.includes('purchase=example')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('the home tunnel ended before receiving the request body');
    sent += new TextDecoder().decode(chunk.value);
  }
  const disconnect = new AbortController();
  const requested = new Promise<void>((resolve) => managed.once('request', () => resolve()));
  const waiting = fetch(`${paths}/next`, { signal: disconnect.signal }).catch(() => {});
  await requested;
  disconnect.abort();
  await waiting;
  await until('direct route', () => current.active() === 'direct');
  const resumed = await running;
  expect(resumed.outcome).toEqual({ kind: 'exited', code: 0 });
  expect(resumed.stderr.bytes.toString()).toContain('curl:');
  expect(resumed.stdout.bytes.toString()).toBe('from-cloud');
  expect(await throughProxy(proxy.url, offlineUrl)).toBe('from-cloud');
  const offline = await runWithProxy(home, commandProxy.url, '/usr/bin/curl', ['-fsS', offlineUrl]);
  expect(offline.outcome).toEqual({ kind: 'exited', code: 0 });
  expect(offline.stdout.bytes.toString()).toBe('from-cloud');
});

it('blocks private destinations before calling the home route', async ({ expect }) => {
  const proxy = await startPublicProxy(isBrowsable, () => { throw new Error('private address reached the tunnel'); });
  onFileFinished(async () => proxy.close());
  await expect(throughProxy(proxy.url, 'http://127.0.0.1/')).rejects.toThrow();
  await expect(throughProxy(proxy.url, 'http://169.254.169.254/')).rejects.toThrow();
  await expect(throughProxy(proxy.url, 'http://[::1]/')).rejects.toThrow();
});

it.runIf(LINUX)('gives a cloud command an HTTP proxy while keeping the host network out of its sandbox', async ({ expect }) => {
  const home = makeHome();
  mkdirSync(home.workspace);
  const socket = join(home.path, 'egress.sock');
  const origin = createServer((_request, response) => response.end('public fixture'));
  const url = await listen(origin, 0);
  onFileFinished(async () => { origin.close(); });
  // Only the fixture uses loopback. The production proxy uses isBrowsable.
  const proxy = await startPublicProxy(() => true, undefined, socket);
  onFileFinished(async () => proxy.close());
  const runCurl = (args: string[]) => runWithProxy(home, socket, '/usr/bin/curl', ['-fsS', '--max-time', '4', ...args, url]);
  const routed = await runCurl([]);
  expect(routed.stderr.bytes.toString()).toBe('');
  expect(routed.outcome).toEqual({ kind: 'exited', code: 0 });
  expect(routed.stdout.bytes.toString()).toBe('public fixture');
  const bypass = await runCurl(['--noproxy', '*']);
  expect(bypass.outcome).toEqual({ kind: 'exited', code: 7 });
});
