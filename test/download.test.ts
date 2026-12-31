import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, it, onTestFinished } from 'vitest';
import { download } from '../src/download.js';
import { ownNpm, tarProgram } from '../src/npm.js';
import { makeHome } from './helpers.js';

const never = new AbortController().signal;

async function serve(body: Buffer, status = 200) {
  const server = createServer((_request, reply) => reply.writeHead(status, { 'content-length': body.length }).end(body));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
}

const sha512 = (body: Buffer) => createHash('sha512').update(body).digest('base64');

function npmArchive(folder: string) {
  mkdirSync(join(folder, 'package', 'bin'), { recursive: true });
  writeFileSync(join(folder, 'package', 'bin', 'npm-cli.js'), 'npm');
  execFileSync(tarProgram(), ['-czf', 'npm.tgz', 'package'], { cwd: folder });
  return readFileSync(join(folder, 'npm.tgz'));
}

describe('downloads', () => {
  it('saves a file that has the expected checksum, and reports how far it is', async ({ expect }) => {
    const body = Buffer.from('a program');
    const to = join(makeHome().path, 'file');
    const seen: [number, number | null][] = [];
    await download({ url: await serve(body), sha256: createHash('sha256').update(body).digest('hex') }, to, never, (received, total) => seen.push([received, total]));
    expect(readFileSync(to, 'utf8')).toBe('a program');
    expect(seen.at(-1)).toEqual([9, 9]);
  });

  it('refuses another file and an error page', async ({ expect }) => {
    const to = join(makeHome().path, 'file');
    const sha256 = '0'.repeat(64);
    await expect(download({ url: await serve(Buffer.from('something else')), sha256 }, to, never)).rejects.toThrow('is not the expected one');
    await expect(download({ url: await serve(Buffer.from('no'), 404), sha256 }, to, never)).rejects.toThrow('refused with status 404');
  });

  it('gives up on a connection that went silent', async ({ expect }) => {
    const server = createServer((_request, reply) => void reply.writeHead(200, { 'content-length': 100 }).write('some'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => { server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
    await expect(download({ url, sha256: '' }, join(makeHome().path, 'file'), never, undefined, 200)).rejects.toThrow('stopped. Check your connection');
  });

  it('shares one npm between two installs, and a cancelled one leaves it to the other', async ({ expect }) => {
    const home = makeHome().path;
    const body = npmArchive(makeHome().path);
    const release = { url: await serve(body), sha512: sha512(body) };
    const cancelled = new AbortController();
    const [one, two] = [ownNpm(home, cancelled.signal, release), ownNpm(home, never, release)];
    cancelled.abort();
    await expect(one).rejects.toThrow('aborted');
    expect(readFileSync(await two, 'utf8')).toBe('npm');
    expect(readdirSync(join(home, 'npm'))).toHaveLength(1);
  });

  it('unpacks npm once, and leaves nothing behind when the download is not npm', async ({ expect }) => {
    const home = makeHome().path;
    const body = npmArchive(makeHome().path);
    const url = await serve(body);
    for (const left of ['10.0.0', 'new-abc']) mkdirSync(join(home, 'npm', left), { recursive: true });
    await expect(ownNpm(home, never, { url, sha512: sha512(Buffer.from('other')) })).rejects.toThrow('is not the expected one');
    expect(readdirSync(join(home, 'npm'))).toEqual([]);
    const script = await ownNpm(home, never, { url, sha512: sha512(body) });
    expect(readFileSync(script, 'utf8')).toBe('npm');
    expect(readdirSync(join(home, 'npm'))).toHaveLength(1);
    expect(await ownNpm(home, never, { url: 'http://127.0.0.1:1/gone', sha512: '' })).toBe(script);
    expect(existsSync(script)).toBe(true);
  });
});
