import { createHmac, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, it, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { makeHome, onFileFinished, runCli } from './helpers.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});
afterEach(() => void vi.mocked(timingSafeEqual).mockClear());

const TOKEN = 'fake-daemon-token-0123456789';
const API_KEY = 'fake-api-key-0123456789';

async function listening<T extends Server>(server: T): Promise<{ server: T; port: number; url: string }> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => sockets.add(socket));
  onFileFinished(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { server, port, url: `http://127.0.0.1:${port}` };
}

const proof = (nonce: string, port: number, token = TOKEN) => createHmac('sha256', token).update(`${nonce}:${port}`).digest('hex');
const nonceIn = (path: string) => /^\/identity\?nonce=([0-9a-f]{64})$/.exec(path)?.[1] ?? '';

type Seen = { path: string; socket: Socket; authorization: string | undefined; body: string };

/* It follows the protocol in src/client.ts. */
async function honestDaemon(token = TOKEN) {
  const seen: Seen[] = [];
  const bodyOf = async (request: IncomingMessage) => {
    let body = '';
    for await (const chunk of request.setEncoding('utf8')) body += String(chunk);
    return body;
  };
  const daemon = await listening(
    createHttpServer((request, response) => {
      void (async () => {
        const path = request.url ?? '';
        const { authorization } = request.headers;
        seen.push({ path, socket: request.socket, authorization, body: await bodyOf(request) });
        const nonce = nonceIn(path);
        if (nonce) return response.end(proof(nonce, request.socket.localPort ?? 0, token));
        if (authorization !== `Bearer ${token}`) return response.writeHead(401).end('{"error":"wrong token"}');
        if (path === '/v1/missing') return response.writeHead(404).end('{"error":"there is no such endpoint"}');
        if (path === '/v1/stream') return response.end('data: {"seq":1,"text":"é"}\n\n: ping\n\ndata: {"seq":2}\n\n');
        return response.end('{"status":"ok"}');
      })();
    }),
  );
  return { ...daemon, seen };
}

type Answer = (nonce: string, port: number) => string | null | Promise<string | null>;

/* It records every byte it gets on every connection. `null` keeps the connection open without an answer. */
async function fakeDaemon(answer: Answer) {
  const received: string[] = [];
  const fake = await listening(
    createServer((socket) => {
      const index = received.push('') - 1;
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        received[index] += chunk.toString('latin1');
        const path = /^GET (\S+) /.exec(chunk.toString('latin1'))?.[1] ?? '';
        void (async () => {
          const reply = await answer(nonceIn(path), socket.localPort ?? 0);
          if (reply === null) return;
          if (/^connection: close/im.test(reply) || !reply.startsWith('HTTP/')) socket.end(reply);
          else socket.write(reply);
        })();
      });
    }),
  );
  return { ...fake, received };
}

const http = (body: string, status = '200 OK', headers = '') => `HTTP/1.1 ${status}\r\n${headers}content-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
const saveKey = (url: string) => new ApiClient(url, TOKEN).call('PUT', '/v1/providers/openai/key', { value: API_KEY });
const failureOf = (attempt: Promise<unknown>) =>
  attempt.then(
    () => 'it did not fail',
    (error: Error) => error.message,
  );

describe('a daemon that proves its identity', () => {
  it('gets the token on the connection that was checked, and not before', async ({ expect }) => {
    const { url, seen } = await honestDaemon();

    expect(await saveKey(url)).toEqual({ status: 'ok' });

    expect(seen.map(({ path, authorization, body }) => ({ path, authorization, body }))).toEqual([
      { path: expect.stringMatching(/^\/identity\?nonce=[0-9a-f]{64}$/), authorization: undefined, body: '' },
      { path: '/v1/providers/openai/key', authorization: `Bearer ${TOKEN}`, body: JSON.stringify({ value: API_KEY }) },
    ]);
    expect(seen[1]?.socket).toBe(seen[0]?.socket);
  });

  it('serves streams and errors', async ({ expect }) => {
    const { url } = await honestDaemon();
    const api = new ApiClient(url, TOKEN);
    const events: unknown[] = [];
    for await (const event of api.events(null)) events.push(event);
    expect(events).toEqual([{ seq: 1, text: 'é' }, { seq: 2 }]);
    await expect(api.call('GET', '/v1/missing')).rejects.toThrow('404: there is no such endpoint');
  });

  it('gets a new nonce for each connection', async ({ expect }) => {
    const { url, seen } = await honestDaemon();
    const api = new ApiClient(url, TOKEN);
    await Promise.all(Array.from({ length: 10 }, () => api.call('GET', '/v1/health')));
    await api.call('GET', '/v1/health');
    const nonces = seen.flatMap(({ path }) => nonceIn(path) || []);
    expect(nonces).toHaveLength(11);
    expect(new Set(nonces).size).toBe(11);
    expect(new Set(seen.map(({ socket }) => socket)).size).toBe(11);
  });

  it('is reached by agentctl', async ({ expect }) => {
    const { url, seen } = await honestDaemon();
    const home = makeHome();
    writeFileSync(join(home.path, 'token'), `${TOKEN}\n`, { mode: 0o600 });
    writeFileSync(join(home.path, 'endpoint.json'), JSON.stringify({ url }));
    await runCli(home, 'sessions');
    expect(seen.map(({ authorization }) => authorization)).toEqual([undefined, `Bearer ${TOKEN}`]);
  });
});

describe('a program that cannot prove its identity', () => {
  const flipped = (text: string) => `${text.slice(0, -1)}${text.endsWith('0') ? '1' : '0'}`;
  const cases: Array<[name: string, answer: Answer, problem: string]> = [
    ['echoes the nonce', (nonce) => http(nonce), 'is wrong'],
    ['has another token', (nonce, port) => http(proof(nonce, port, 'another-token')), 'is wrong'],
    ['is wrong in the last digit', (nonce, port) => http(flipped(proof(nonce, port))), 'is wrong'],
    ['proves another port', (nonce, port) => http(proof(nonce, port + 1)), 'is wrong'],
    ['proves another nonce', (_nonce, port) => http(proof('0'.repeat(64), port)), 'is wrong'],
    ['sends the start of the proof', (nonce, port) => http(proof(nonce, port).slice(0, 32)), 'is wrong'],
    ['adds text to the proof', (nonce, port) => http(`${proof(nonce, port)}\n`), 'is wrong'],
    ['sends an empty answer', () => http(''), 'is wrong'],
    ['sends garbage as the proof', () => http('\u0000é{"proof":true}'.repeat(5_000)), 'is wrong'],
    ['accepts every request', () => http('{"sessions":[]}'), 'is wrong'],
    ['has no identity route', () => http('{"error":"not found"}', '404 Not Found'), 'it answered 404'],
    ['asks for the token, as an agentd without the route does', () => http('{"error":"send the token"}', '401 Unauthorized'), 'it answered 401'],
    ['sends the proof with an error status', (nonce, port) => http(proof(nonce, port), '500 Oops'), 'it answered 500'],
    ['redirects', () => http('', '302 Found', 'location: /elsewhere\r\n'), 'it answered 302'],
    ['switches protocols', () => 'HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n', 'cannot reach the daemon'],
    ['does not speak HTTP', () => 'garbage\r\n\r\n', 'cannot reach the daemon'],
    ['closes the connection without an answer', () => '', 'cannot reach the daemon'],
    ['never answers', () => null, 'did not answer the identity check in time'],
    ['closes the connection after a valid proof', (nonce, port) => http(proof(nonce, port), '200 OK', 'connection: close\r\n'), 'it closed the connection after the identity check'],
  ];

  it.concurrent.for(cases)('gets no token and no API key when it %s', async ([, answer, problem], { expect }) => {
    const { url, received } = await fakeDaemon(answer);

    expect(await failureOf(saveKey(url))).toContain(problem);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatch(/^GET \/identity\?nonce=[0-9a-f]{64} HTTP\/1\.1\r\n/);
    expect(received[0]?.match(/HTTP\/1\.1\r\n/g)).toHaveLength(1);
    expect(received[0]).not.toMatch(/authorization/i);
    expect(received[0]).not.toContain(TOKEN);
    expect(received[0]).not.toContain(API_KEY);
  });

  it('gets no token when it passes the nonce on to the daemon on another port', async ({ expect }) => {
    const real = await honestDaemon();
    const { url, received } = await fakeDaemon(async (nonce) => http(await (await fetch(`${real.url}/identity?nonce=${nonce}`)).text()));
    expect(await failureOf(saveKey(url))).toContain('is wrong');
    expect(real.seen).toHaveLength(1);
    expect(received.join('')).not.toContain(TOKEN);
  });

  it('gets no token from agentctl, which says why', async ({ expect }) => {
    const { url, received } = await fakeDaemon(() => http('{"sessions":[]}'));
    const home = makeHome();
    writeFileSync(join(home.path, 'token'), TOKEN, { mode: 0o600 });
    writeFileSync(join(home.path, 'endpoint.json'), JSON.stringify({ url }));
    const { code, stderr } = await runCli(home, 'sessions');
    expect(code).toBe(1);
    expect(stderr).toContain(`the program at ${url} did not prove that it is your agentd, so the token was not sent`);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toContain(TOKEN);
  });
});

it('compares the proof in constant time', async ({ expect }) => {
  const compared = vi.mocked(timingSafeEqual);
  const wrong = 'f'.repeat(64);
  const { url, port, received } = await fakeDaemon(() => http(wrong));
  await failureOf(saveKey(url));
  const nonce = nonceIn(/^GET (\S+) /.exec(received[0] ?? '')?.[1] ?? '');
  expect(compared.mock.calls.map((sides) => sides.map(String))).toEqual([[wrong, proof(nonce, port)]]);
});
