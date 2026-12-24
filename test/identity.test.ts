import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { Agent, createServer, request, type IncomingMessage, type RequestOptions } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeAll, describe, it } from 'vitest';
import { readEndpoint } from '../src/config.js';
import { makeHome, onFileFinished, runCli, spawnDaemon, type DaemonProcess } from './helpers.js';

const TOKEN = 'fake-daemon-token-0123456789';
const NONCE = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const IDENTITY = `/identity?nonce=${NONCE}`;
const BEARER = { authorization: `Bearer ${TOKEN}` };

const proof = (nonce: string, port: number) => createHmac('sha256', TOKEN).update(`${nonce}:${port}`).digest('hex');

async function ask(port: number, path: string, options: RequestOptions = {}) {
  const outgoing = request({ host: '127.0.0.1', port, path, ...options }).end();
  const [response] = (await once(outgoing, 'response')) as [IncomingMessage];
  const { statusCode: status, headers, socket } = response;
  return { status, headers, socket, body: await text(response) };
}

function homeWithToken() {
  const home = makeHome();
  writeFileSync(join(home.path, 'token'), `${TOKEN}\n`, { mode: 0o600 });
  return home;
}

const home = homeWithToken();
let daemon: DaemonProcess;
let port: number;

beforeAll(async () => {
  daemon = await spawnDaemon(home);
  port = Number(new URL(readEndpoint(home.path)).port);
});

describe('the identity route of agentd', () => {
  it('answers a valid nonce with the proof alone, and needs no token', async ({ expect }) => {
    expect(proof(NONCE, 7717), 'the test vector of the protocol').toBe('dde5465207441f8825a2e9289189d4c6a179bff34e28c4e52b4f2f38af969874');

    const { status, headers, body } = await ask(port, IDENTITY);

    expect(status).toBe(200);
    expect(body).toBe(proof(NONCE, port));
    expect(JSON.stringify(headers)).not.toContain(TOKEN);
    expect(daemon.log.join('\n')).not.toContain(TOKEN);
  });

  it('takes the port from its socket and not from the Host header', async ({ expect }) => {
    const { body } = await ask(port, IDENTITY, { headers: { host: '127.0.0.1:7717' } });
    expect(body).toBe(proof(NONCE, port));
  });

  it('keeps the connection open for the request with the token', async ({ expect }) => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    onFileFinished(async () => agent.destroy());
    const checked = await ask(port, IDENTITY, { agent });
    const { status, body, socket } = await ask(port, '/v1/health', { agent, headers: BEARER });
    expect({ status, body }).toEqual({ status: 200, body: '{"status":"ok"}' });
    expect(socket).toBe(checked.socket);
  });

  it('still has the connection when the request with the token is seconds late', async ({ expect }) => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    onFileFinished(async () => agent.destroy());
    const checked = await ask(port, IDENTITY, { agent });
    await sleep(8_000);
    const { status, socket } = await ask(port, '/v1/health', { agent, headers: BEARER });
    expect(status).toBe(200);
    expect(socket).toBe(checked.socket);
  });

  const refused: Array<[what: string, path: string, method?: string]> = [
    ['no nonce', '/identity'],
    ['an empty nonce', '/identity?nonce='],
    ['a short nonce', IDENTITY.slice(0, -1)],
    ['a long nonce', `${IDENTITY}0`],
    ['an uppercase nonce', `/identity?nonce=${NONCE.toUpperCase()}`],
    ['a nonce that is not hex', `/identity?nonce=${'g'.repeat(64)}`],
    ['an escaped nonce', `/identity?nonce=%30${NONCE.slice(1)}`],
    ['a line break after the nonce', `${IDENTITY}%0A`],
    ['a parameter after the nonce', `${IDENTITY}&port=7717`],
    ['a parameter before the nonce', `/identity?port=7717&nonce=${NONCE}`],
    ['two nonces', `${IDENTITY}&nonce=${NONCE}`],
    ['a slash after the path', `/identity/?nonce=${NONCE}`],
    ['another path', `/v1/identity?nonce=${NONCE}`],
    ['POST', IDENTITY, 'POST'],
    ['PUT', IDENTITY, 'PUT'],
    ['DELETE', IDENTITY, 'DELETE'],
    ['OPTIONS', IDENTITY, 'OPTIONS'],
  ];

  it.for(refused)('answers 401 without a proof to %s', async ([, path, method = 'GET'], { expect }) => {
    const { status, body } = await ask(port, path, { method });
    expect(status).toBe(401);
    expect(JSON.parse(body)).toEqual({ error: 'send the token from the daemon home as a Bearer token' });
  });

  it('answers 401 to HEAD', async ({ expect }) => {
    expect(await ask(port, IDENTITY, { method: 'HEAD' })).toMatchObject({ status: 401, body: '' });
  });
});

describe('agentctl', () => {
  it('creates and lists sessions after the identity check', async ({ expect }) => {
    const created = await runCli(home, 'new', 'checked daemon');
    expect(created).toMatchObject({ code: 0, stderr: '' });
    const listed = await runCli(home, 'sessions');
    expect(listed).toMatchObject({ code: 0, stderr: '' });
    expect(listed.stdout).toContain(created.stdout.trim());
  });

  it('gives no token to a program that passes the nonce on to agentd from another port', async ({ expect }) => {
    const seen: Array<{ path: string | undefined; authorization: string | undefined }> = [];
    const answers: Array<number | undefined> = [];
    const relay = createServer((incoming, response) => {
      seen.push({ path: incoming.url, authorization: incoming.headers.authorization });
      void ask(port, incoming.url ?? '', { headers: { host: incoming.headers.host } }).then(({ status, body }) => {
        answers.push(status);
        response.writeHead(status ?? 500).end(body);
      });
    }).listen(0, '127.0.0.1');
    await once(relay, 'listening');
    onFileFinished(async () => relay.close());
    const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
    const stale = homeWithToken();
    writeFileSync(join(stale.path, 'endpoint.json'), JSON.stringify({ url }));

    const { code, stderr } = await runCli(stale, 'sessions');

    expect(code).toBe(1);
    expect(stderr).toContain('its answer to the identity check is wrong');
    expect(answers).toEqual([200]);
    expect(seen).toEqual([{ path: expect.stringMatching(/^\/identity\?nonce=[0-9a-f]{64}$/), authorization: undefined }]);
  });
});
