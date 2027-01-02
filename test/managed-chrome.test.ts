import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { findChromium } from '../src/browser/chromium.js';
import { ManagedChrome, releaseIn, type BrowserSetup } from '../src/browser/managed-chrome.js';
import { createLogger } from '../src/logger.js';
import { PIP } from './browsing.js';
import { makeHome, onFileFinished, startInProcess, until } from './helpers.js';

/** A computer that has what the installation uses and no browser, whatever the one that runs the tests has. */
const programs = mkdtempSync(join(tmpdir(), 'skydocked-programs-'));
if (process.platform === 'linux') {
  for (const name of ['tar', 'xz']) symlinkSync(execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), join(programs, name));
  process.env.PATH = programs;
}

/** Answers what the trial asks. The real Chrome is checked by scripts/verify/managed-browser.mjs. */
const FAKE_CHROME = `#!${process.execPath}
const fs = require('node:fs');
let unread = '';
fs.createReadStream(null, { fd: 3 }).on('end', () => process.exit()).on('data', (chunk) => {
  const calls = (unread + chunk).split('\\0');
  unread = calls.pop();
  for (const { id } of calls.map((text) => JSON.parse(text))) fs.writeSync(4, JSON.stringify({ id, result: { targetId: 't', sessionId: 's' } }) + '\\0');
});`;
const says = (text: string) => `#!/bin/sh\necho '${text}' >&2\nexit 1\n`;

const member = (name: string, data: Buffer) =>
  Buffer.concat([Buffer.from(`${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(data.length).padEnd(10)}\`\n`), data, Buffer.alloc(data.length % 2, '\n')]);

function packageOf(program: string): Buffer {
  const root = mkdtempSync(join(tmpdir(), 'skydocked-chrome-'));
  const folder = join(root, 'opt/google/chrome');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'chrome'), program);
  chmodSync(join(folder, 'chrome'), 0o755);
  const files = execFileSync('tar', ['--create', '--xz', '--directory', root, '.']);
  return Buffer.concat([Buffer.from('!<arch>\n'), member('debian-binary', Buffer.from('2.0\n')), member('control.tar.xz', Buffer.from('odd')), member('data.tar.xz', files)]);
}

type Shelf = { version: string; deb: Buffer; sha256?: string; size?: number; installedKb?: number; cutAt?: number };
async function startSource(first: Shelf) {
  const shelf = { current: first, downloads: 0 };
  const server = createServer((request, response) => {
    const { version, deb, sha256 = hash('sha256', deb), size = deb.length, installedKb = 1, cutAt } = shelf.current;
    if (request.url === '/dists/stable/main/binary-amd64/Packages') {
      return void response.end(`Package: google-chrome-beta\nVersion: 999.0.0.0-1\n\nPackage: google-chrome-stable\nVersion: ${version}-1\nInstalled-Size: ${installedKb}\nFilename: pool/main/g/google-chrome-stable/chrome_${version}-1_amd64.deb\nSize: ${size}\nSHA256: ${sha256}\n`);
    }
    shelf.downloads++;
    response.writeHead(200, { 'content-length': deb.length });
    if (cutAt === undefined) return void response.end(deb);
    response.write(deb.subarray(0, cutAt), () => response.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => void server.close());
  return Object.assign(shelf, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
}

const V1 = '100.0.0.9';
const V2 = '100.0.0.10';
const logger = createLogger((value) => value);
const managed = (home: string, source: string, configured?: string) => new ManagedChrome({ home, source, configured, canInstall: true, logger, args: undefined });
const settled = async (chrome: ManagedChrome): Promise<BrowserSetup> => {
  await until('the setup to end', () => chrome.view().state !== 'installing');
  return chrome.view();
};
const inFolder = (home: string) => (existsSync(join(home, 'browser')) ? readdirSync(join(home, 'browser')) : []);

describe.skipIf(process.platform !== 'linux')('the browser that Skydocked installs', () => {
  it('downloads once, starts it, and is found from then on', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const home = makeHome().path;
    const chrome = managed(home, source.url);
    let told = 0;
    chrome.onInstalled(() => told++);
    chrome.install();
    expect(chrome.install()).toMatchObject({ state: 'installing' });
    expect(await settled(chrome)).toEqual({ state: 'ready' });
    expect(chrome.find()).toBe(join(home, 'browser', V1, 'chrome'));
    expect([source.downloads, told, inFolder(home)]).toEqual([1, 1, [V1]]);
    expect(managed(home, source.url).find(true)).toBe(chrome.find());
  });

  it.for<[string, Partial<Shelf>, string]>([
    ['is cut off', { cutAt: 40 }, 'interrupted'],
    ['does not match its checksum', { sha256: 'a'.repeat(64) }, 'damaged'],
    ['is longer than listed', { size: 20 }, 'damaged'],
    ['does not fit on the disk', { installedKb: 1e12 }, 'free disk space'],
    ['cannot start its sandbox', { deb: packageOf(says('[1:1:FATAL:setuid_sandbox_host.cc(1)] The SUID sandbox helper binary was found, but is not configured correctly.')) }, 'troubleshooting guide'],
    ['misses a library', { deb: packageOf(says('chrome: error while loading shared libraries: libnss3.so: cannot open')) }, 'libnss3.so'],
  ])('leaves nothing behind when the download %s, and works on the next try', async ([, broken, reason], { expect }) => {
    const good = { version: V1, deb: packageOf(FAKE_CHROME) };
    const source = await startSource({ ...good, ...broken });
    const home = makeHome().path;
    const chrome = managed(home, source.url);
    chrome.install();
    expect(await settled(chrome)).toMatchObject({ state: 'failed', error: expect.stringContaining(reason) });
    expect([chrome.find(), inFolder(home)]).toEqual([null, []]);
    source.current = good;
    chrome.install();
    expect(await settled(chrome)).toEqual({ state: 'ready' });
  });

  it('updates to a newer version, keeps the one in use, and keeps the old one when the new one does not start', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const home = makeHome().path;
    const chrome = managed(home, source.url);
    chrome.install();
    await settled(chrome);
    const inUse = chrome.find()!;

    source.current = { version: V2, deb: packageOf(says('broken')) };
    chrome.keepUpdated(0);
    await until('the broken update', () => source.downloads === 2);
    await chrome.close();
    expect([chrome.find(), inFolder(home)]).toEqual([inUse, [V1]]);

    source.current = { version: V2, deb: packageOf(FAKE_CHROME) };
    const again = managed(home, source.url);
    again.keepUpdated(0);
    await until('the update', () => again.find() !== inUse);
    expect(again.find()).toBe(join(home, 'browser', V2, 'chrome'));
    expect(readFileSync(inUse, 'utf8')).toBe(FAKE_CHROME);
    await again.close();
    managed(home, source.url);
    expect(inFolder(home)).toEqual([V2]);
  });

  it('clears what an interrupted installation left when agentd starts', ({ expect }) => {
    const home = makeHome().path;
    for (const name of ['unpacking', 'trial-profile']) mkdirSync(join(home, 'browser', name), { recursive: true });
    writeFileSync(join(home, 'browser', 'download.deb'), 'half');
    expect(managed(home, 'http://127.0.0.1:1/').find()).toBeNull();
    expect(inFolder(home)).toEqual([]);
  });

  it('gives up on a browser that never opens a page, and stops with agentd meanwhile', async ({ expect }) => {
    const silent = FAKE_CHROME.replace('for (const { id } of calls.map((text) => JSON.parse(text)))', "for (const { id } of calls.map((text) => JSON.parse(text)).filter(({ method }) => method !== 'Runtime.evaluate'))");
    const source = await startSource({ version: V1, deb: packageOf(silent) });
    const home = makeHome().path;
    const impatient = new ManagedChrome({ home, source: source.url, configured: undefined, canInstall: true, logger, args: undefined, trialMs: 300 });
    impatient.install();
    expect(await settled(impatient)).toMatchObject({ state: 'failed', error: expect.stringContaining('did not open a page') });

    const chrome = managed(home, source.url);
    let told = 0;
    chrome.onInstalled(() => told++);
    chrome.install();
    await until('the trial', () => existsSync(join(home, 'browser', 'trial-profile')));
    await chrome.close();
    expect([told, inFolder(home)]).toEqual([0, []]);
  });

  it('starts and installs although an old file cannot be removed, and ignores a version without a program', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const home = makeHome().path;
    const stuck = join(home, 'browser', '99.0.0.1', 'locked');
    mkdirSync(join(stuck, 'inside'), { recursive: true });
    chmodSync(stuck, 0o500);
    onFileFinished(async () => chmodSync(stuck, 0o700));
    const chrome = managed(home, source.url);
    let told = 0;
    chrome.onInstalled(() => told++);
    expect(chrome.view()).toEqual({ state: 'missing' });
    chrome.install();
    expect([await settled(chrome), told]).toEqual([{ state: 'ready' }, 1]);
  });

  it('uses a browser that is already installed, and downloads none', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const installed = join(mkdtempSync(join(tmpdir(), 'skydocked-chrome-')), 'google-chrome');
    writeFileSync(installed, FAKE_CHROME, { mode: 0o755 });
    process.env.PATH = `${programs}:${dirname(installed)}`;
    try {
      const chrome = managed(makeHome().path, source.url);
      expect([chrome.install(), chrome.find(), source.downloads]).toEqual([{ state: 'ready' }, installed, 0]);
    } finally {
      process.env.PATH = programs;
    }
  });

  it('uses the path in config.json and installs nothing then', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const home = makeHome().path;
    expect(managed(home, source.url, process.execPath).find()).toBe(process.execPath);
    expect(managed(home, source.url, '/missing').install()).toEqual({ state: 'unsupported' });
    expect(source.downloads).toBe(0);
  });

  it('turns on for a Bot and an open Browser tab without a restart', async ({ expect }) => {
    const source = await startSource({ version: V1, deb: packageOf(FAKE_CHROME) });
    const { api, daemon } = await startInProcess(makeHome(), undefined, { browserSource: source.url });
    const views: string[] = [];
    const stopped = new AbortController();
    const stream = await fetch(`${daemon.url}/v1/browser/bots/${PIP.id}/stream`, { headers: { authorization: `Bearer ${daemon.token}` }, signal: stopped.signal });
    void (async () => { for await (const chunk of stream.body!) views.push(Buffer.from(chunk).toString()); })().catch(() => {});
    await until('the first view', () => views.join('').includes('missing'));
    expect(await api.call('GET', '/v1/browser/setup')).toEqual({ state: 'missing' });
    const { tools } = await api.call<{ tools: { name: string }[] }>('GET', '/v1/tools');
    expect(tools.map(({ name }) => name)).toContain('browser_open');
    await api.call('POST', '/v1/browser/setup');
    await until('the browser', () => views.join('').includes('closed'));
    await until('the setup', async () => (await api.call<BrowserSetup>('GET', '/v1/browser/setup')).state === 'ready');
    stopped.abort();
  });
});

describe('the list of Chrome releases', () => {
  it('refuses an entry that could lead elsewhere', ({ expect }) => {
    const entry = (file: string) => `Package: google-chrome-stable\nVersion: 1.2.3.4-1\nInstalled-Size: 5\nFilename: ${file}\nSize: 9\nSHA256: ${'b'.repeat(64)}\n`;
    expect(releaseIn(entry('pool/main/g/chrome_1.deb'))).toMatchObject({ version: '1.2.3.4', bytes: 9, installedBytes: 5120 });
    for (const file of ['https://example.com/a.deb', '/etc/a.deb', 'pool/../../a.deb', 'pool/a.exe']) expect(() => releaseIn(entry(file))).toThrow('no longer lists');
    expect(() => releaseIn('<html>')).toThrow('no longer lists');
  });
});

it('prefers a full Chrome for a window, and honors a configured path', ({ expect }) => {
  const folder = makeHome().path;
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const desktop = join(folder, 'google-chrome' + suffix);
  const headless = join(folder, 'chrome-headless-shell' + suffix);
  for (const file of [desktop, headless]) writeFileSync(file, '', { mode: 0o700 });
  vi.stubEnv('PATH', folder);
  try {
    expect(findChromium(undefined, true)).toBe(desktop);
    expect(findChromium(undefined)).toBe(headless);
    expect(findChromium(headless, true)).toBe(headless);
  } finally {
    vi.unstubAllEnvs();
  }
});
