import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { isInside, loadConfig, loadOrCreateToken, loadSecrets, readEndpoint, saveSecrets, writeEndpoint } from '../src/config.js';
import { openKeychain } from '../src/keychain.js';
import { windowsPrivateStorage } from '../src/windows-storage.js';

/** The storage helpers that this process started. */
async function helpers() {
  const query = `ConvertTo-Json @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='orbit-storage.exe'" | Select-Object ProcessId, CommandLine)`;
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true });
  return (JSON.parse(stdout) as { ProcessId: number; CommandLine: string }[]).filter(({ CommandLine }) => CommandLine.includes(' serve '));
}

describe.runIf(process.platform === 'win32')('Windows private storage', () => {
  const roots: string[] = [];
  function temporaryHome() {
    const root = mkdtempSync(join(tmpdir(), "Orbit's [test] é-"));
    roots.push(root);
    return root;
  }

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('restricts the home and new files to the user and rejects a public token', () => {
    const home = temporaryHome();
    const config = loadConfig(home);
    expect(isInside(config.workspace, config.home)).toBe(false);
    expect(isInside(config.home, config.workspace)).toBe(true);
    const token = loadOrCreateToken(home);
    expect(loadOrCreateToken(home)).toBe(token);
    saveSecrets(home, { TEST: 'dummy-value' });
    expect(loadSecrets(home)).toEqual({ TEST: 'dummy-value' });
    writeEndpoint(home, 'http://localhost:7717');
    expect(readEndpoint(home)).toBe('http://localhost:7717');
    const acl = execFileSync('icacls.exe', [home], { encoding: 'utf8' });
    expect(acl).toContain('(OI)(CI)(F)');
    expect(acl).not.toContain('(I)');
    execFileSync('icacls.exe', [join(home, 'token'), '/grant', '*S-1-1-0:R']);
    expect(() => loadOrCreateToken(home)).toThrow('open to other users');
  }, 120_000);

  it('flushes the database backup without replacing an earlier backup', () => {
    const home = temporaryHome();
    loadConfig(home);
    const partial = join(home, 'db.bak.partial');
    const destination = join(home, 'db.bak');
    const publish = () => windowsPrivateStorage([partial], { action: 'publishBackup', destination });
    writeFileSync(partial, 'first');
    publish();
    writeFileSync(partial, 'second');
    expect(publish).toThrow('publishBackup');
    expect(readFileSync(destination, 'utf8')).toBe('first');
    expect(readFileSync(partial, 'utf8')).toBe('second');
  });

  it('answers every request with one helper, starts another when it dies, and lets no other process ask it', async () => {
    const home = temporaryHome();
    const check = () => windowsPrivateStorage([home], { action: 'check' });
    windowsPrivateStorage([home], { action: 'secure' });
    check();
    const [helper, ...others] = await helpers();
    expect(others).toEqual([]);
    const pipe = /serve (\S+)/.exec(helper?.CommandLine ?? '')?.[1] ?? '';
    const intruder = spawnSync(process.execPath, ['-e', `require('node:fs').openSync(${JSON.stringify(`\\\\.\\pipe\\${pipe}`)}, 'r+')`], { encoding: 'utf8' });
    expect(intruder.stderr).toContain('EBUSY');

    process.kill(helper?.ProcessId ?? 0);
    await expect.poll(async () => (await helpers()).length, { timeout: 10_000 }).toBe(0);
    check();
    expect(await helpers()).toHaveLength(1);
  }, 60_000);

  it('sends nothing to another program that opened the pipe first', async () => {
    windowsPrivateStorage([temporaryHome()], { action: 'secure' });
    const pipe = `\\\\.\\pipe\\agentd-storage-test-${process.pid}`;
    const heard: string[] = [];
    const impostor = createServer((socket) => {
      socket.write('{}\n');
      socket.on('data', (data) => heard.push(data.toString()));
    }).listen(pipe);
    await once(impostor, 'listening');
    const asking = spawn(process.execPath, ['--input-type=module', '--eval', `
      const crypto = await import('node:crypto');
      const { syncBuiltinESMExports } = await import('node:module');
      crypto.default.randomUUID = () => 'test-${process.pid}';
      syncBuiltinESMExports();
      const { windowsPrivateStorage } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../dist/windows-storage.js')).href)});
      windowsPrivateStorage(['C:/'], { action: 'protect', key: Buffer.from('dummy-value'), secure: false });
    `], { stdio: ['ignore', 'ignore', 'pipe'] });
    const said = await text(asking.stderr);
    impostor.close();
    expect(said).toContain('another program answered in place of the storage helper');
    expect(heard).toEqual([]);
  }, 60_000);

  it('refuses to change the permissions of a junction target', () => {
    const link = join(temporaryHome(), 'redirect');
    const target = temporaryHome();
    symlinkSync(target, link, 'junction');
    expect(() => loadConfig(link)).toThrow('link');
    expect(readdirSync(target)).toEqual([]);
  });

  it('reopens a DPAPI-protected key and refuses a damaged key without replacing it', async () => {
    const home = temporaryHome();
    const chain = await openKeychain({ home });
    expect(chain.kind).toBe('encrypted-file');
    await chain.set('TEST', 'dummy-value');
    const folder = join(home, 'keychain');
    const key = join(folder, 'key');
    const store = join(folder, 'secrets.enc');
    expect(readdirSync(folder).sort()).toEqual(['key', 'secrets.enc']);
    expect(readFileSync(key).length).toBeGreaterThan(32);
    const encrypted = readFileSync(store, 'utf8');
    expect(encrypted).not.toContain('dummy-value');
    expect(await (await openKeychain({ home })).get('TEST')).toBe('dummy-value');
    writeFileSync(key, Buffer.alloc(32));
    await expect(chain.set('TEST', 'replacement')).rejects.toThrow('unprotect');
    expect(readFileSync(store, 'utf8')).toBe(encrypted);
    expect(readFileSync(key)).toEqual(Buffer.alloc(32));
  }, 120_000);

  it('updates and deletes entries and rejects a publicly readable store', async () => {
    const home = temporaryHome();
    const chain = await openKeychain({ home });
    await chain.set('TEST', 'first dummy value');
    await chain.set('TEST', 'second dummy value');
    expect(await chain.get('TEST')).toBe('second dummy value');
    await chain.delete('TEST');
    expect(await chain.list()).toEqual([]);
    execFileSync('icacls.exe', [join(home, 'keychain', 'secrets.enc'), '/grant', '*S-1-1-0:R']);
    await expect(chain.list()).rejects.toThrow('open to other users');
  }, 120_000);
});
