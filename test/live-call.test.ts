import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { beforeAll, describe, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { ApiClient } from '../src/client.js';
import { Calls, CLOSE, type Caller, type OpenLine } from '../src/live-call/calls.js';
import { loopback } from '../src/live-call/loopback.js';
import { addCallRoutes } from '../src/live-call/routes.js';
import { makeHome, onFileFinished, root, Session, spawnDaemon, startInProcess, until, type DaemonProcess, type Home } from './helpers.js';

type CallList = { calls: Array<{ sessionId: string; startedAt: string }> };

const samples = (...values: number[]) => Buffer.from(Int16Array.from(values).buffer);
const tokenOf = (home: Home) => readFileSync(join(home.path, 'token'), 'utf8').trim();
const activeCalls = async (api: ApiClient) => (await api.call<CallList>('GET', '/v1/calls')).calls.map(({ sessionId }) => sessionId);

function dial(url: string, sessionId: string, token: string) {
  const socket = new WebSocket(`${url.replace('http', 'ws')}/v1/sessions/${sessionId}/call`, { headers: { authorization: `Bearer ${token}` } });
  const heard: Buffer[] = [];
  socket.on('message', (data: Buffer) => heard.push(data));
  socket.on('error', () => {});
  const closed = once(socket, 'close').then(([code]) => code as number);
  return { socket, heard, closed, open: once(socket, 'open') };
}

async function startRelay(home: string) {
  const relay = spawn(process.execPath, [join(root, 'apps/mobile/relay/orbit-relay.mjs'), '--host', '127.0.0.1', '--port', '0', '--home', home], { stdio: ['ignore', 'pipe', 'inherit'] });
  onFileFinished(async () => void relay.kill('SIGKILL'));
  let said = '';
  relay.stdout.on('data', (chunk: Buffer) => (said += chunk.toString()));
  const address = await until('the relay to start', () => /127\.0\.0\.1:\d+/.exec(said)?.[0]);
  return { relay, url: `http://${address}` };
}

describe('a call through the relay', () => {
  const home = makeHome();
  let daemon: DaemonProcess;
  let session: Session;
  let token: string;

  beforeAll(async () => {
    daemon = await spawnDaemon(home);
    session = await Session.create(daemon.api);
    token = tokenOf(home);
  });

  it('carries sound both ways, and ends for both sides when the caller hangs up', async ({ expect }) => {
    const { url } = await startRelay(home.path);
    const { socket, heard, open, closed } = dial(url, session.id, token);
    await open;
    expect(await activeCalls(daemon.api)).toEqual([session.id]);

    const sent = Array.from({ length: 50 }, (_, index) => samples(index, -index, 32_767, -32_768));
    for (const sound of sent) socket.send(sound);
    await until('all sound to come back', () => heard.length === sent.length);
    expect(heard).toEqual(sent);

    socket.close(1000);
    expect(await closed).toBe(1000);
    await until('the call to end', async () => (await activeCalls(daemon.api)).length === 0);
  });

  it('leaves no call behind when the connection of the caller is reset', async ({ expect }) => {
    const { url } = await startRelay(home.path);
    const { socket, open } = dial(url, session.id, token);
    const [answer] = (await once(socket, 'upgrade')) as [IncomingMessage];
    await open;
    expect(await activeCalls(daemon.api)).toEqual([session.id]);
    answer.socket.resetAndDestroy();
    await until('the call to end', async () => (await activeCalls(daemon.api)).length === 0);
  });

  it('leaves no call behind when the relay dies, and the caller hears of it', async ({ expect }) => {
    const { relay, url } = await startRelay(home.path);
    const { open, closed } = dial(url, session.id, token);
    await open;
    expect(await activeCalls(daemon.api)).toEqual([session.id]);
    relay.kill('SIGKILL');
    expect(await closed).toBe(1006);
    await until('the call to end', async () => (await activeCalls(daemon.api)).length === 0);
  });

  it('ends for the caller when agentd dies', async ({ expect }) => {
    const other = makeHome();
    const dying = await spawnDaemon(other);
    const { id } = await Session.create(dying.api);
    const { url } = await startRelay(other.path);
    const { open, closed } = dial(url, id, tokenOf(other));
    await open;
    await dying.kill();
    expect(await closed).toBe(1006);
  });
});

describe('the call route of agentd', () => {
  async function setUp() {
    const { daemon, api } = await startInProcess(makeHome());
    return { daemon, api, session: await Session.create(api) };
  }

  function upgrade(url: string, path: string, headers: Record<string, string>): Promise<IncomingMessage> {
    const { hostname, port } = new URL(url);
    const handshake = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
    return new Promise((resolve, reject) => {
      request({ hostname, port, path, headers: { ...handshake, ...headers } })
        .on('response', resolve)
        .on('upgrade', (_answer, socket) => (socket.destroy(), reject(new Error('agentd took the call'))))
        .on('error', reject)
        .end();
    });
  }

  it('refuses a call that a normal request could not make, and keeps running', async ({ expect }) => {
    const { daemon, api, session } = await setUp();
    const allowed = { authorization: `Bearer ${daemon.token}` };
    const path = `/v1/sessions/${session.id}/call`;
    const refusal = async (at: string, headers: Record<string, string>) => {
      const answer = await upgrade(daemon.url, at, headers);
      return [answer.statusCode, ((await json(answer)) as { error: string }).error];
    };

    expect(await refusal(path, {})).toEqual([401, expect.stringContaining('Bearer token')]);
    expect(await refusal(path, { authorization: 'Bearer wrong' })).toEqual([401, expect.stringContaining('Bearer token')]);
    expect(await refusal(path, { ...allowed, host: 'evil.example' })).toEqual([401, expect.stringContaining('Bearer token')]);
    expect(await refusal('/v1/sessions/nobody/call', allowed)).toEqual([404, 'there is no such session']);
    expect(await refusal('/v1/sessions/%zz/call', allowed)).toEqual([404, 'there is no such session']);
    expect(await activeCalls(api)).toEqual([]);
  });

  it('answers a request for something else as if it asked for no upgrade', async ({ expect }) => {
    const { daemon } = await setUp();
    const answer = await upgrade(daemon.url, '/v1/health', { authorization: `Bearer ${daemon.token}`, connection: 'Upgrade, HTTP2-Settings', upgrade: 'h2c' });
    expect([answer.statusCode, await json(answer)]).toEqual([200, { status: 'ok' }]);
  });

  async function serveCalls(hasSession: () => boolean) {
    const errors: string[] = [];
    const server = createServer();
    addCallRoutes(server, { calls: new Calls(loopback), log: { hasSession }, token: 'right', logger: { error: (message) => void errors.push(message) } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    onFileFinished(async () => void server.close());
    const connections = () => new Promise<number>((resolve, reject) => server.getConnections((error, count) => (error ? reject(error) : resolve(count))));
    return { port: (server.address() as AddressInfo).port, errors, connections };
  }

  it('lets go of a caller that keeps its side of a refused call open', async ({ expect }) => {
    const { port, connections } = await serveCalls(() => false);
    const caller = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    onFileFinished(async () => void caller.destroy());
    caller.write('GET /v1/sessions/s/call HTTP/1.1\r\nhost: x\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n');
    const [answer] = (await once(caller, 'data')) as [Buffer];
    expect(answer.toString()).toMatch(/^HTTP\/1\.1 401 /);
    await until('the connection to close', async () => (await connections()) === 0);
  });

  it('drops only the call when an error stops it from starting', async ({ expect }) => {
    const { port, errors, connections } = await serveCalls(() => {
      throw new Error('the disk failed');
    });
    const { open, closed } = dial(`http://127.0.0.1:${port}`, 's', 'right');
    expect((await Promise.allSettled([open, closed])).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(errors).toEqual(['a call could not start']);
    await until('the connection to close', async () => (await connections()) === 0);
  });

  it('moves a chat to its newest call', async ({ expect }) => {
    const { daemon, api, session } = await setUp();
    const first = dial(daemon.url, session.id, daemon.token);
    await first.open;
    const second = dial(daemon.url, session.id, daemon.token);
    await second.open;
    expect(await first.closed).toBe(CLOSE.movedToNewCall);
    expect(await activeCalls(api)).toEqual([session.id]);
    second.socket.send(samples(7));
    await until('sound on the newest call', () => second.heard.length === 1);
  });

  it('ends its calls when it stops', async ({ expect }) => {
    const { daemon, session } = await setUp();
    const call = dial(daemon.url, session.id, daemon.token);
    await call.open;
    await daemon.stop();
    expect(await call.closed).toBe(CLOSE.stopping);
  });

  it.for([
    ['text', 'hello'],
    ['half a sample', Buffer.from([1, 2, 3])],
  ] as const)('ends a call that sends %s', async ([, message], { expect }) => {
    const { daemon, api, session } = await setUp();
    const call = dial(daemon.url, session.id, daemon.token);
    await call.open;
    call.socket.send(message);
    expect(await call.closed).toBe(CLOSE.notSound);
    expect(await activeCalls(api)).toEqual([]);
  });
});

describe('a call that stops answering', () => {
  async function setUp({ autoPong = true, pingMs = 40 }) {
    let hangUps = 0;
    let say: Caller['say'] = () => {};
    const openLine: OpenLine = (_sessionId, caller) => {
      say = (sound) => caller.say(sound);
      return { hear() {}, hangUp: () => void hangUps++ };
    };
    const calls = new Calls(openLine, pingMs);
    const server = createServer();
    new WebSocketServer({ server }).on('connection', (socket) => calls.start('chat', socket));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    onFileFinished(async () => void server.close());
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, { autoPong });
    client.on('error', () => {});
    onFileFinished(async () => client.terminate());
    await once(client, 'open');
    await until('the call to start', () => calls.list().length === 1);
    return { calls, client, say: (sound: Buffer) => say(sound), hangUps: () => hangUps };
  }
  const severalPings = () => new Promise((resolve) => setTimeout(resolve, 400));

  it('ends when no ping is answered, and hangs up once', async ({ expect }) => {
    const { calls, client, hangUps } = await setUp({ autoPong: false });
    await once(client, 'close');
    await until('the call to end', () => calls.list().length === 0);
    calls.close();
    expect(hangUps()).toBe(1);
  });

  it('goes on while pings are answered', async ({ expect }) => {
    const { calls, hangUps } = await setUp({});
    await severalPings();
    expect([calls.list().length, hangUps()]).toEqual([1, 0]);
  });

  it('ends when the caller does not take the sound that it gets', async ({ expect }) => {
    const { calls, client, say, hangUps } = await setUp({ pingMs: 60_000 });
    client.pause();
    const second = Buffer.alloc(48_000);
    for (let sent = 0; sent < 2_000 && calls.list().length > 0; sent++) {
      say(second);
      if (sent % 50 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    await until('the call to end', () => calls.list().length === 0);
    expect(hangUps()).toBe(1);
  });
});
