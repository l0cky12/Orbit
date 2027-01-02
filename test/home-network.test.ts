import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID, X509Certificate } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { connect, createServer as createTcp, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { duplexPair, type Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { fetch as fetchThrough } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { reach } from '../src/boxes/server-vm-tls.js';
import { WebSocketServer } from 'ws';
import { PROOF_NAMESPACE, statementOf } from '../src/boxes/vm-proof.js';
import { ApiClient } from '../src/client.js';
import { allowedHosts, allowHost, forgetHost, parsePlace, permit, runConnector } from '../src/home/network.js';
import { forwardHome } from '../src/home/gateway.js';
import { startNetworkRoute } from '../src/home-route.js';
import { listen } from '../src/http.js';
import { makeHome, onFileFinished, startInProcess, until } from './helpers.js';

const folder = () => mkdtempSync(join(tmpdir(), 'home-network-'));
const id = '00000000-0000-4000-8000-000000000000';
/* A test needs a machine that is not loopback, and this computer has one address of that kind. */
const lan = Object.values(networkInterfaces()).flat().find((each) => each?.family === 'IPv4' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(each.address))?.address;

function keyPair(where: string, name: string) {
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(where, name)]);
  return join(where, name);
}
const of = { host: '192.168.1.5', port: 8006 };
function proofOf(key: string): string {
  return execFileSync('ssh-keygen', ['-Y', 'sign', '-n', PROOF_NAMESPACE, '-f', key], { input: statementOf(of), stdio: ['pipe', 'pipe', 'ignore'] }).toString();
}

async function machine() {
  const at = folder();
  const host = keyPair(at, 'host');
  const port = await new Promise<number>((resolve) => {
    const probe = createTcp().listen(20_000 + Math.floor(Math.random() * 10_000), lan, () => { const { port: free } = probe.address() as AddressInfo; probe.close(() => resolve(free)); });
  });
  const sshd = spawn('/usr/sbin/sshd', ['-D', '-f', '/dev/null', '-o', `ListenAddress=${lan}:${port}`, '-o', `HostKey=${host}`, '-o', 'PidFile=none'], { stdio: 'ignore' });
  onFileFinished(async () => void sshd.kill());
  await until('sshd', () => new Promise<boolean>((resolve) => { const socket = connect(port, lan!).on('connect', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false)); }));
  return { at, host, port };
}

describe('what a connector allows', () => {
  it('accepts a host with a port and nothing else', () => {
    expect(parsePlace('PVE.home.arpa:8006')).toEqual({ host: 'pve.home.arpa', port: 8006 });
    expect(parsePlace('[fd00::5]:443')).toEqual({ host: 'fd00::5', port: 443 });
    for (const text of ['192.168.1.5', 'https://pve:8006', 'user@pve:22', 'pve:0', 'pve:70000', 'pve:22/x', '']) expect(() => parsePlace(text), text).toThrow();
  });

  it('never allows this computer, a link-local address or the address of cloud metadata', async () => {
    const at = folder();
    for (const text of ['127.0.0.1:22', 'localhost:22', '[::1]:22', '169.254.169.254:80', '0.0.0.0:22', '100.100.100.200:80', '[fd00:ec2::254]:80']) await expect(allowHost(at, text), text).rejects.toThrow(/may never reach/);
    expect(allowedHosts(at)).toEqual([]);
  });

  it('refuses another port, another host, and a name that moved', async () => {
    const hosts = [{ host: '192.168.1.5', port: 8006, address: '192.168.1.5' }, { host: 'localhost', port: 22, address: '192.168.1.9' }];
    expect((await permit(hosts, { id, host: '192.168.1.5', port: 8006 })).address).toBe('192.168.1.5');
    for (const place of [{ host: '192.168.1.5', port: 22 }, { host: '192.168.1.6', port: 8006 }, { host: 'localhost', port: 22 }]) {
      await expect(permit(hosts, { id, ...place }), JSON.stringify(place)).rejects.toThrow(/not allowed|is now/);
    }
  });
});

describe.runIf(process.platform === 'linux' && lan)('a VM', () => {
  it('is reachable only with a proof made from the key that it holds, on a host that is allowed', async () => {
    const { at, host, port } = await machine();
    const hosts = [{ ...of, address: of.host }, { ...of, host: '192.168.1.6', address: '192.168.1.6' }];
    const ask = (proof: string, more = {}) => permit(hosts, { id, host: lan!, port, vm: { of, proof }, ...more });
    expect((await ask(proofOf(host))).address).toBe(lan);
    /* A stolen or compromised Home knows the public key of a machine, and can sign only with keys of its own. */
    await expect(ask(proofOf(keyPair(at, 'other')))).rejects.toThrow(/not a VM that Skydocked made/);
    await expect(ask(readFileSync(`${host}.pub`, 'utf8'))).rejects.toThrow(/not valid/);
    await expect(ask(proofOf(host), { vm: { of: { host: 'pve', port: 1 }, proof: proofOf(host) } })).rejects.toThrow(/not allowed/);
    await expect(ask(proofOf(host), { vm: { of: { ...of, host: '192.168.1.6' }, proof: proofOf(host) } }), 'the proof for another server').rejects.toThrow(/not a VM|not valid/);
    await expect(ask(proofOf(host), { port: 443 })).rejects.toThrow(/not a port/);
    await expect(ask(proofOf(host), { host: '127.0.0.1' })).rejects.toThrow(/private network/);
  });
});

it('fails at once when the way to a server that it checked before is closed', async () => {
  const at = folder();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(at, 'key'), '-out', join(at, 'cert'), '-subj', '/CN=pve', '-days', '2'], { stdio: 'ignore' });
  const cert = readFileSync(join(at, 'cert'));
  const pve = createHttps({ key: readFileSync(join(at, 'key')), cert }, (request, response) => void (request.url === '/slow' || response.end('ok'))).listen(0, '127.0.0.1');
  await new Promise((resolve) => pve.once('listening', resolve));
  onFileFinished(async () => { pve.closeAllConnections(); pve.close(); });
  const { port } = pve.address() as AddressInfo;
  const open: Duplex[] = [];
  let isAllowed = true;
  const { origin, dispatcher } = await reach(`https://127.0.0.1:${port}`, new X509Certificate(cert).fingerprint256, () => {
    const [near, far] = duplexPair();
    open.push(near);
    if (isAllowed) far.pipe(connect(port, '127.0.0.1')).pipe(far);
    else setImmediate(() => near.destroy());
    return near;
  });
  const ask = (path: string) => fetchThrough(origin + path, { signal: AbortSignal.timeout(4_000), ...(dispatcher && { dispatcher }) }).then((reply) => reply.text(), (error: Error) => error.name);
  expect(await ask('/')).toBe('ok');
  const slow = ask('/slow');
  await sleep(200);
  isAllowed = false;
  for (const each of open) each.destroy();
  expect(await slow).toBe('TypeError');
  expect(await ask('/')).toBe('TypeError');
});

describe.runIf(process.platform === 'linux' && lan)('a managed Home', () => {
  async function connected(saved: object[] = []) {
    const home = makeHome();
    writeFileSync(join(home.path, 'box-hosts.json'), JSON.stringify({ hosts: saved }));
    const { daemon, api } = await startInProcess(home, undefined, { managedAccountId: randomUUID() });
    const gateway = createServer((request, response) => void forwardHome(new ApiClient(daemon.url, daemon.token), request, response, { managed: true, cli: false }).catch(() => response.destroy()));
    const server = await listen(gateway, 0);
    const at = folder();
    const stop = new AbortController();
    const lines: string[] = [];
    const connect = () => runConnector({ folder: at, server, token: 'device', signal: stop.signal, log: (line) => lines.push(line) });
    onFileFinished(async () => { stop.abort(); gateway.closeAllConnections(); gateway.close(); });
    const ask = async (method: string, path: string, body?: object) => {
      const reply = await fetch(`${server}/v1/boxes${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
      return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
    };
    return { api, at, ask, connect, lines, online: () => until('the connector', async () => ((await ask('GET', '/network')).body.network as { connected: boolean }).connected) };
  }

  it('checks a server and an SSH host only through the connector, and never directly', async () => {
    const { at, ask, connect, lines, online } = await connected();
    const files = folder();
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(files, 'key'), '-out', join(files, 'cert'), '-subj', '/CN=pve', '-days', '2'], { stdio: 'ignore' });
    const seen: string[] = [];
    const pve = createHttps({ key: readFileSync(join(files, 'key')), cert: readFileSync(join(files, 'cert')) }, (request, response) => {
      seen.push(`${request.url} ${request.headers.authorization}`);
      response.writeHead(401).end();
    }).listen(0, lan);
    new WebSocketServer({ server: pve, path: '/api/current' }).on('connection', (socket) => socket.on('message', (data) => socket.send(JSON.stringify({ id: JSON.parse(String(data)).id, result: false }))));
    await new Promise((resolve) => pve.once('listening', resolve));
    onFileFinished(async () => { pve.closeAllConnections(); pve.close(); });
    const host = { name: 'pve', platform: 'pve', address: `https://${lan}:${(pve.address() as AddressInfo).port}`, token: 'a@pve!b=secret' };
    const { port } = await machine();
    const user = userInfo().username;
    const ssh = { name: 'lab', platform: 'hv', address: `ssh://${user}@${lan}:${port}` };

    /* Both servers answer on this computer, so an error here means that Home did not go around the connector. */
    for (const each of [host, ssh]) expect(JSON.stringify(await ask('POST', '/hosts/check', each))).toMatch(/Start the connector/);
    void connect();
    await online();
    for (const each of [host, ssh]) expect((await ask('POST', '/hosts/check', each)).status).toBeGreaterThanOrEqual(400);
    expect(lines.filter((line) => line.includes('is not allowed')).length).toBeGreaterThanOrEqual(2);

    await allowHost(at, `${lan}:${(pve.address() as AddressInfo).port}`);
    await allowHost(at, `${lan}:${port}`);
    const { certificate } = (await ask('POST', '/hosts/check', host)).body;
    expect(certificate).toBe(new X509Certificate(readFileSync(join(files, 'cert'))).fingerprint256);
    expect(seen).toEqual([]);
    expect(JSON.stringify(await ask('POST', '/hosts/check', { ...host, settings: { certificate } }))).toMatch(/refused these credentials/);
    expect(seen[0]).toContain('secret');
    /* More calls than connections that can be open at once, so each one has to end. */
    const nas = { name: 'nas', platform: 'nas', address: host.address, token: '1-wrong-nas-key', settings: { certificate, storage: 'tank/boxes', image: '/mnt/tank/debian.qcow2' } };
    for (let call = 0; call < 40; call++) expect(JSON.stringify(await ask('POST', '/hosts/check', nas)), `call ${call}`).toMatch(/refused the API key/);
    const key = (await ask('POST', '/hosts/check', ssh)).body.certificate;
    expect(key).toMatch(/^SHA256:/);
    expect(JSON.stringify(await ask('POST', '/hosts/check', { ...ssh, settings: { certificate: 'SHA256:' + 'A'.repeat(43) } }))).toMatch(/another key/);
  }, 40_000);

  it('uses no socket or program of the cloud computer', async () => {
    const saved = [{ name: 'docker', address: 'unix:///var/run/docker.sock' }, { name: 'vb', address: 'local', platform: 'vb' }];
    const { ask } = await connected(saved);
    const { hosts } = (await ask('GET', '')).body as { hosts: { status: unknown }[] };
    expect(hosts.map(({ status }) => JSON.stringify(status))).toEqual([expect.stringMatching(/Home runs in the cloud/), expect.stringMatching(/Home runs in the cloud/)]);
    for (const { name: _, ...host } of saved) {
      expect(JSON.stringify(await ask('POST', '/hosts/check', { name: 'here', ...host }))).toMatch(/Home runs in the cloud/);
    }
    expect((await ask('GET', '/discovery')).body).toEqual({ detected: [] });
  });

  it('starts without ssh, and still uses nothing of the cloud computer', async () => {
    vi.stubEnv('PATH', folder());
    const { ask } = await connected();
    vi.unstubAllEnvs();
    expect((await ask('GET', '/network')).body).toEqual({ network: { connected: false, sshKey: '' } });
    expect(JSON.stringify(await ask('POST', '/hosts/check', { name: 'here', address: 'unix:///var/run/docker.sock' }))).toMatch(/Home runs in the cloud/);
  });

  it('ends a connection when its host is forgotten', async () => {
    const at = folder();
    const echo = createTcp((socket) => void socket.pipe(socket)).listen(0, lan);
    await new Promise((resolve) => echo.once('listening', resolve));
    onFileFinished(async () => void echo.close());
    const place = { host: lan!, port: (echo.address() as AddressInfo).port };
    const route = startNetworkRoute();
    onFileFinished(async () => route.close());
    const plain = createServer((request, response) => void route.answer(request, response));
    const server = await listen(plain, 0);
    onFileFinished(async () => { plain.closeAllConnections(); plain.close(); });
    await allowHost(at, `${place.host}:${place.port}`);
    const stop = new AbortController();
    const running = runConnector({ folder: at, server, token: 'device', signal: stop.signal, log: () => {} });
    await until('the connector', () => route.active() === 'home');
    const far = route.dial(place)!;
    far.on('error', () => {}).write('hello');
    expect(String(await new Promise((resolve) => far.once('data', resolve)))).toBe('hello');
    const closed = new Promise((resolve) => far.once('close', resolve));
    expect(forgetHost(at, `${place.host}:${place.port}`)).toBe(true);
    await closed;
    stop.abort();
    await running;
  });
});
