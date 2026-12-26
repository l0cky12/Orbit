import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { proofOf } from '../src/api/identity';
import { createRelay, isTailscaleAddress, tailscaleAddress } from '../relay/orbit-relay.mjs';

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((run) => run()));

async function start(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => (server.closeAllConnections(), server.close()));
  return (server.address() as AddressInfo).port;
}

async function setUp() {
  const home = mkdtempSync(join(tmpdir(), 'orbit-relay-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const seen: Array<{ method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }> = [];
  const closed: string[] = [];
  const daemon = createServer(async (incoming, outgoing) => {
    let body = '';
    for await (const chunk of incoming) body += String(chunk);
    seen.push({ method: incoming.method, url: incoming.url, headers: incoming.headers, body });
    if (incoming.url?.endsWith('/stream')) {
      outgoing.writeHead(200, { 'content-type': 'text/event-stream' });
      outgoing.write('data: 1\n\n');
      outgoing.on('close', () => closed.push('stream'));
      return;
    }
    outgoing.writeHead(202, { 'content-type': 'application/json', 'set-cookie': 'a=b' }).end('{"ok":true}');
  });
  const port = await start(daemon);
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${port}` }));
  const relay = `http://127.0.0.1:${await start(createRelay({ home }))}`;
  return { home, port, relay, seen, closed };
}
const headers = { authorization: 'Bearer t' };

test('passes on a shared Page without a token, and nothing else', async () => {
  const { relay, seen } = await setUp();
  const path = `/share/${'aB3_-'.repeat(8)}abc`;
  expect((await fetch(relay + path)).status).toBe(202);
  expect(seen).toMatchObject([{ method: 'GET', url: path, body: '' }]);
  for (const other of ['/share/', '/share/short', `${path}/..`, `${path}?x=1`, `${path}x`]) expect((await fetch(relay + other)).status, other).toBe(404);
  for (const method of ['POST', 'PUT', 'DELETE']) expect((await fetch(relay + path, { method })).status, method).toBe(404);
  expect(seen).toHaveLength(1);
});

function rawGet(relay: string, path: string): Promise<number | undefined> {
  const { hostname, port } = new URL(relay);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, headers }, (answer) => (answer.resume(), resolve(answer.statusCode))).on('error', reject).end();
  });
}

test('passes a request on under the address that agentd accepts', async () => {
  const { port, relay, seen } = await setUp();
  const reply = await fetch(`${relay}/v1/sessions?x=1`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', cookie: 'no' }, body: '{"a":1}' });
  expect([reply.status, await reply.json(), reply.headers.get('cache-control'), reply.headers.get('set-cookie')]).toEqual([202, { ok: true }, 'no-store', null]);
  expect(seen).toMatchObject([{ method: 'POST', url: '/v1/sessions?x=1', body: '{"a":1}', headers: { host: `127.0.0.1:${port}`, authorization: 'Bearer t' } }]);
  expect(seen[0]?.headers).not.toHaveProperty('cookie');
});

test.each(['/oauth/callback?code=1', '/v1/../oauth/callback', '/v1/%2e%2e/oauth/callback', '/v1/..\\oauth/callback', '/', '/v1'])('does not pass on %s', async (path) => {
  const { relay, seen } = await setUp();
  expect(await rawGet(relay, path)).toBe(404);
  expect(seen).toEqual([]);
});

test('needs a token before it opens a connection to agentd', async () => {
  const { relay, seen } = await setUp();
  expect((await fetch(`${relay}/v1/health`)).status).toBe(401);
  expect(seen).toEqual([]);
});

test('a body cannot carry a second request to agentd', async () => {
  const { relay, seen } = await setUp();
  const hidden = 'DELETE /v1/memories/1 HTTP/1.1\r\nhost: x\r\nx-rest: ';
  const socket = connect(Number(new URL(relay).port), '127.0.0.1');
  socket.write(`GET /v1/health HTTP/1.1\r\nhost: x\r\nauthorization: Bearer fake\r\ntransfer-encoding: chunked\r\n\r\n${hidden.length.toString(16)}\r\n${hidden}\r\n0\r\n\r\n`);
  await once(socket, 'data');
  socket.destroy();
  await fetch(`${relay}/v1/health`, { headers: { authorization: 'Bearer real' } });
  expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(['GET /v1/health']);
  expect(seen[0]?.headers.authorization).toBe('Bearer real');
});

test('proves that it can read the token, without showing it', async () => {
  const { home, relay } = await setUp();
  writeFileSync(join(home, 'token'), 'secret\n');
  const nonce = 'ab'.repeat(32);
  const reply = await fetch(`${relay}/identity?nonce=${nonce}`);
  expect([reply.status, await reply.text()]).toEqual([200, proofOf('secret', nonce, new URL(relay).port)]);
  expect(await rawGet(relay, '/identity?nonce=short')).toBe(404);
});

test('sends a stream on at once, and closes it when the phone goes away', async () => {
  const { relay, closed } = await setUp();
  const controller = new AbortController();
  const reply = await fetch(`${relay}/v1/sessions/s/stream`, { headers, signal: controller.signal });
  const { value } = await reply.body!.getReader().read();
  expect(new TextDecoder().decode(value)).toBe('data: 1\n\n');
  controller.abort();
  await expect.poll(() => closed).toEqual(['stream']);
});

test('says when agentd is not running, or when its file names another computer', async () => {
  const { home, relay } = await setUp();
  for (const url of ['http://127.0.0.1:1', 'http://192.168.1.1:80']) {
    writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url }));
    const reply = await fetch(`${relay}/v1/health`, { headers });
    expect([reply.status, await reply.json()]).toEqual([502, { error: expect.stringContaining('not running') }]);
  }
});

test('finds the Tailscale address of this computer', () => {
  const ipv4 = (address: string) => [{ family: 'IPv4', address }];
  expect(tailscaleAddress({ lo: ipv4('127.0.0.1'), eth0: ipv4('192.168.1.2'), tailscale0: ipv4('100.99.1.2') } as never)).toBe('100.99.1.2');
  expect(tailscaleAddress({ eth0: ipv4('10.0.0.1'), wwan0: ipv4('100.70.1.2') } as never)).toBeUndefined();
  expect(['100.64.0.1', '100.127.9.9', '100.63.0.1', '100.128.0.1'].map(isTailscaleAddress)).toEqual([true, true, false, false]);
});
