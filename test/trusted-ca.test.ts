import { execFileSync, spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { it } from 'vitest';
import { Browser } from '../src/browser/browser.js';
import { findChromium } from '../src/browser/chromium.js';
import { startDaemon } from '../src/daemon.js';
import { runCommand } from '../src/process.js';
import { initializeTrustedCAs, setTrustedCAs, TrustedCAInputError, trustedCAs } from '../src/trusted-ca.js';
import { makeHome } from './helpers.js';

const BODY = 'Skydocked trusted CA test';
// The cloud image uses Linux command sandboxes and Chromium's NSS database.
const LINUX = process.platform === 'linux';
const chromium = findChromium(process.env.SKYDOCKED_CHROMIUM);
const hasCertutil = LINUX && spawnSync('certutil', ['-H'], { stdio: 'ignore' }).error === undefined;

async function fixture() {
  const home = makeHome();
  mkdirSync(home.workspace);
  const generate = (...args: string[]) => execFileSync('openssl', args, { cwd: home.path, stdio: 'ignore' });
  generate('req', '-new', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '2', '-subj', '/CN=Skydocked Test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', 'root.key', '-out', 'root.pem');
  generate('req', '-new', '-newkey', 'rsa:2048', '-noenc', '-subj', '/CN=localhost', '-keyout', 'server.key', '-out', 'server.csr');
  writeFileSync(join(home.path, 'leaf.ext'), 'basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  generate('x509', '-req', '-in', 'server.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-days', '1', '-extfile', 'leaf.ext', '-out', 'server.pem');
  const read = (name: string) => readFileSync(join(home.path, name), 'utf8');
  const leaf = read('server.pem');
  const server = createServer({ key: read('server.key'), cert: leaf }, (_, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${BODY}</title><p>${BODY}</p>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    home, leaf, cert: read('root.pem'), key: read('root.key'),
    url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

it('persists valid CAs, rejects mixed input atomically, and changes daemon TLS trust', async ({ expect }) => {
  const { home, leaf, cert, key, url, close } = await fixture();
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const read = async () => (await fetch(url)).text();
  try {
    daemon = await startDaemon(home.path);
    await expect(read()).rejects.toThrow();
    const pem = cert.replaceAll('\r\n', '\n');
    setTrustedCAs(home.path, [pem, pem.replaceAll('\n', '\r\n')]);
    expect(trustedCAs(home.path)).toEqual([pem]);
    const stored = new X509Certificate(trustedCAs(home.path)[0] ?? '');
    expect(stored.subject).toBe('CN=Skydocked Test CA');
    expect(Date.parse(stored.validTo)).toBeGreaterThan(Date.now());
    await expect(read()).resolves.toContain(BODY);
    for (const rejected of ['garbage', cert.replace(/MI./, '%%%'), leaf, key, cert + key, cert + cert]) {
      expect(() => setTrustedCAs(home.path, [cert, rejected])).toThrow(TrustedCAInputError);
      expect(trustedCAs(home.path)).toEqual([pem]);
    }
    await daemon.stop();
    daemon = undefined;
    daemon = await startDaemon(home.path);
    await expect(read()).resolves.toContain(BODY);
    setTrustedCAs(home.path, []);
    expect(trustedCAs(home.path)).toEqual([]);
    await expect(read()).rejects.toThrow();
  } finally {
    await daemon?.stop();
    close();
  }
});

it.runIf(LINUX)('changes TLS trust for new sandboxed network commands', async ({ expect }) => {
  const { home, cert, url, close } = await fixture();
  const curl = () => runCommand({
    program: 'curl',
    args: ['--disable', '--silent', '--show-error', '--max-time', '5', url],
    cwd: home.workspace,
    env: { PATH: '/usr/bin:/bin' },
    home: home.path,
    workspace: home.workspace,
    network: true,
    timeoutMs: 10_000,
    captureBytes: 4_096,
    signal: new AbortController().signal,
  });
  try {
    expect((await curl()).outcome).toEqual({ kind: 'exited', code: 60 });
    setTrustedCAs(home.path, [cert]);
    const trusted = await curl();
    expect(trusted.stderr.bytes.toString()).toBe('');
    expect(trusted.outcome).toEqual({ kind: 'exited', code: 0 });
    expect(trusted.stdout.bytes.toString()).toContain(BODY);
    setTrustedCAs(home.path, []);
    expect((await curl()).outcome).toEqual({ kind: 'exited', code: 60 });
  } finally {
    close();
  }
}, 30_000);

it.skipIf(chromium === null || !hasCertutil)('reloads Chromium trust when a CA is added or removed', async ({ expect, signal }) => {
  if (chromium === null) throw new Error('Chromium is required');
  const { home, cert, url, close } = await fixture();
  const browser = new Browser({
    program: () => chromium,
    args: [],
    home: home.path,
    idleMs: 30_000,
    logger: { info: () => {}, error: () => {} },
    secrets: { redact: (value) => value },
    isAllowed: (address) => address === '127.0.0.1',
  });
  const stop = initializeTrustedCAs(home.path, () => void browser.reloadTrust());
  // Each trust change requires a cold start. Share the test deadline across all three opens.
  const open = () => browser.open({ profile: 'test', chat: 'test' }, signal,
    (page, actionSignal) => page.open(url, actionSignal));
  try {
    await expect(open()).rejects.toThrow('ERR_CERT_AUTHORITY_INVALID');
    setTrustedCAs(home.path, [cert]);
    await expect(open()).resolves.toMatchObject({ title: BODY });
    setTrustedCAs(home.path, []);
    await expect(open()).rejects.toThrow('ERR_CERT_AUTHORITY_INVALID');
  } finally {
    stop();
    await browser.close();
    close();
  }
}, 45_000);
