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
  const server = createRelay({ home });
  const relay = `http://127.0.0.1:${await start(server)}`;
  const connections = () => new Promise<number>((resolve, reject) => server.getConnections((error, count) => (error ? reject(error) : resolve(count))));
  return { home, port, relay, seen, closed, connections };
}
const headers = { authorization: 'Bearer t' };

/** Sends `after` right behind the request for a call, before any answer. Gives the whole answer, and keeps its own side of the connection open. */
async function dial(relay: string, path: string, { after = '', authorization = 'Bearer t', method = 'GET' } = {}): Promise<string> {
  const socket = connect({ port: Number(new URL(relay).port), host: '127.0.0.1', allowHalfOpen: true });
  cleanups.push(() => socket.destroy());
  let answer = '';
  socket.on('data', (chunk) => (answer += String(chunk)));
  socket.write(`${method} ${path} HTTP/1.1\r\nhost: x\r\nconnection: Upgrade\r\nupgrade: websocket\r\nauthorization: ${authorization}\r\ncookie: no\r\nsec-websocket-version: 13\r\nsec-websocket-key: k\r\n\r\n${after}`);
  await once(socket, 'end');
  return answer;
}

test('passes on a shared Page without a token, and nothing else', async () => {
  const { relay, seen } = await setUp();
  const path = `/share/${'aB3_-'.repeat(8)}abc`;
  expect((await fetch(relay + path)).status).toBe(202);
  expect(seen).toMatchObject([{ method: 'GET', url: path, body: '' }]);
  for (const other of ['/share/', '/share/short', `${path}/..`, `${path}?x=1`, `${path}x`]) expect((await fetch(relay + other)).status, other).toBe(404);
  for (const method of ['POST', 'PUT', 'DELETE']) expect((await fetch(relay + path, { method })).status, method).toBe(404);
  expect(seen).toHaveLength(1);
});

function rawGet(relay: string, path: string, sent: Record<string, string> = headers): Promise<number | undefined> {
  const { hostname, port } = new URL(relay);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, headers: sent }, (answer) => (answer.resume(), resolve(answer.statusCode))).on('error', reject).end();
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

test('passes on an upgrade for a call only, and answers any other request as if it asked for none', async () => {
  const { relay, seen } = await setUp();
  const wantsMore = { ...headers, connection: 'Upgrade, HTTP2-Settings', upgrade: 'h2c' };
  expect(await rawGet(relay, '/v1/health', wantsMore)).toBe(202);
  expect(await rawGet(relay, '/oauth/callback', wantsMore)).toBe(404);
  expect(seen.map(({ url }) => url)).toEqual(['/v1/health']);
  expect(seen[0]?.headers).not.toHaveProperty('upgrade');
});

test('needs a token for a call, and lets go of a phone that keeps its side of a refused call open', async () => {
  const { relay, seen, connections } = await setUp();
  expect(await dial(relay, '/v1/sessions/s/call', { authorization: '' })).toMatch(/^HTTP\/1\.1 401 /);
  expect(seen).toEqual([]);
  await expect.poll(connections).toBe(0);
});

test('passes on the method, so that agentd can refuse a call that is not a GET', async () => {
  const { relay, seen } = await setUp();
  await dial(relay, '/v1/sessions/s/call', { method: 'POST' });
  expect(seen).toMatchObject([{ method: 'POST', url: '/v1/sessions/s/call' }]);
});

test.each([
  ['agentd ends the call', true],
  ['agentd goes on sending', false],
])('lets go of a phone that stopped reading, when %s', async (_when, ends) => {
  const { home, relay, connections } = await setUp();
  const agentd = createServer().on('upgrade', (_incoming, socket) => {
    cleanups.push(() => socket.destroy());
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: a\r\n\r\n');
    socket.write(Buffer.alloc(32 * 1_048_576));
    if (ends) socket.end();
  });
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${await start(agentd)}` }));
  const phone = connect(Number(new URL(relay).port), '127.0.0.1').on('error', () => {});
  cleanups.push(() => phone.destroy());
  phone.write('GET /v1/sessions/s/call HTTP/1.1\r\nhost: x\r\nconnection: Upgrade\r\nupgrade: websocket\r\nauthorization: Bearer t\r\n\r\n');
  await once(phone, 'data');
  phone.pause();
  await expect.poll(connections, { timeout: 4_000 }).toBe(0);
});

test('gives up on a call when agentd does not answer', { timeout: 15_000 }, async () => {
  const { home, relay } = await setUp();
  const silent = createServer(() => {});
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${await start(silent)}` }));
  expect(await dial(relay, '/v1/sessions/s/call')).toMatch(/^HTTP\/1\.1 502 [\s\S]*does not answer/);
});

test('gives the phone the reason when agentd refuses a call, and passes on nothing that the phone sent behind it', async () => {
  const { port, relay, seen } = await setUp();
  const answer = await dial(relay, '/v1/sessions/s/call', { after: 'DELETE /v1/memories/1 HTTP/1.1\r\nhost: x\r\n\r\n' });
  expect(answer).toMatch(/^HTTP\/1\.1 202 [\s\S]*\{"ok":true\}$/);
  expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(['GET /v1/sessions/s/call']);
  expect(seen[0]?.headers).toMatchObject({ host: `127.0.0.1:${port}`, authorization: 'Bearer t', 'sec-websocket-key': 'k' });
  expect(seen[0]?.headers).not.toHaveProperty('cookie');
});

test('says that agentd does not answer when a call cannot reach it', async () => {
  const { home, relay } = await setUp();
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: 'http://127.0.0.1:1' }));
  expect(await dial(relay, '/v1/sessions/s/call')).toMatch(/^HTTP\/1\.1 502 [\s\S]*does not answer/);
});

test('finds the Tailscale address of this computer', () => {
  const ipv4 = (address: string) => [{ family: 'IPv4', address }];
  expect(tailscaleAddress({ lo: ipv4('127.0.0.1'), eth0: ipv4('192.168.1.2'), tailscale0: ipv4('100.99.1.2') } as never)).toBe('100.99.1.2');
  expect(tailscaleAddress({ eth0: ipv4('10.0.0.1'), wwan0: ipv4('100.70.1.2') } as never)).toBeUndefined();
  expect(['100.64.0.1', '100.127.9.9', '100.63.0.1', '100.128.0.1'].map(isTailscaleAddress)).toEqual([true, true, false, false]);
});
