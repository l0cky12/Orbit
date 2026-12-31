import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EncryptedFileKeychain, openKeychain, SecretServiceKeychain, secretToolRunner, sharedKeychain, type SecretToolResult, type SecretToolRunner } from '../src/keychain.js';
import { allowOtherReaders, expectPrivateFile, makeHome } from './helpers.js';

const VALUE = 'dummy-keychain-value-0123456789';
const OTHER = 'dummy-other-value-9876543210\nattribute.name = FORGED\n';

const paths = (home: string) => {
  const directory = join(home, 'keychain');
  return { directory, key: join(directory, 'key'), store: join(directory, 'secrets.enc') };
};
const modeOf = (path: string) => statSync(path).mode & 0o777;

function fakeSecretTool() {
  const calls: { args: string[]; input: string; timeoutMs: number }[] = [];
  const items = new Map<string, { name: string; value: string }>();
  const done = (code: number, stdout = '', stderr = ''): SecretToolResult => ({ code, stdout, stderr });
  const run: SecretToolRunner = async (args, options) => {
    calls.push({ args, ...options });
    const [action, ...rest] = args;
    const attributes = rest.filter((arg) => !arg.startsWith('--'));
    const id = attributes.join(' ');
    if (action === 'store') {
      items.set(id, { name: attributes.at(-1) ?? '', value: options.input });
      return done(0);
    }
    if (action === 'lookup') {
      const item = items.get(id);
      return item ? done(0, item.value) : done(1);
    }
    if (action === 'clear') return done(items.delete(id) ? 0 : 1);
    const found = [...items].filter(([key]) => key.startsWith(`${id} name `)).map(([, item]) => item);
    return done(0, found.map(({ value }) => `[/1]\nsecret = ${value}\n`).join(''), found.map(({ name }) => `attribute.application = agentd\nattribute.name = ${name}\n`).join(''));
  };
  return { calls, items, run };
}

const answers = (result: Partial<SecretToolResult>): SecretToolRunner => async () => ({ code: 0, stdout: '', stderr: '', ...result });
const fails = (message: string): SecretToolRunner => async () => {
  throw new Error(message);
};

afterEach(() => {
  vi.unstubAllEnvs();
});

const BACKENDS = [
  { kind: 'encrypted-file', open: (home: string) => new EncryptedFileKeychain(home) },
  { kind: 'secret-service', open: (home: string) => new SecretServiceKeychain(home, fakeSecretTool().run) },
];

describe.each(BACKENDS)('the $kind keychain', ({ open }) => {
  it('stores, replaces, lists and deletes secrets', async () => {
    const keychain = open(makeHome().path);
    await keychain.set('B_KEY', VALUE);
    await keychain.set('A_KEY', VALUE);
    await keychain.set('A_KEY', OTHER);
    expect(await keychain.get('A_KEY')).toBe(OTHER);
    expect(await keychain.get('B_KEY')).toBe(VALUE);
    expect(await keychain.list()).toEqual(['A_KEY', 'B_KEY']);
    await keychain.delete('A_KEY');
    expect(await keychain.get('A_KEY')).toBeNull();
    expect(await keychain.list()).toEqual(['B_KEY']);
  });

  it('treats a missing secret as absent', async () => {
    const keychain = open(makeHome().path);
    expect(await keychain.get('MISSING')).toBeNull();
    expect(await keychain.list()).toEqual([]);
    await expect(keychain.delete('MISSING')).resolves.toBeUndefined();
  });

  it.each(['', '--all', 'two words', 'line\nbreak', '../key'])('refuses the name %j', async (name) => {
    const keychain = open(makeHome().path);
    await expect(keychain.get(name)).rejects.toThrow('not a valid secret name');
    await expect(keychain.set(name, VALUE)).rejects.toThrow('not a valid secret name');
    await expect(keychain.delete(name)).rejects.toThrow('not a valid secret name');
  });
});

describe('the encrypted file', () => {
  it('keeps secrets for the next start without writing a name or value in the clear', async () => {
    const { path } = makeHome();
    await new EncryptedFileKeychain(path).set('A_KEY', VALUE);
    expect(await new EncryptedFileKeychain(path).get('A_KEY')).toBe(VALUE);
    const text = readFileSync(paths(path).store, 'utf8');
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain('A_KEY');
    expect(text).not.toContain(Buffer.from(VALUE).toString('base64').slice(0, 20));
  });

  it('is private to the user and leaves no draft behind', async () => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    await keychain.set('A_KEY', OTHER);
    const { directory, key, store } = paths(path);
    if (process.platform === 'win32') {
      expect(execFileSync('icacls.exe', [directory], { encoding: 'utf8' })).toContain('(OI)(CI)(F)');
      expectPrivateFile(key);
      expectPrivateFile(store);
    } else {
      expect([modeOf(directory), modeOf(key), modeOf(store)]).toEqual([0o700, 0o600, 0o600]);
    }
    expect(readdirSync(directory).sort()).toEqual(['key', 'secrets.enc']);
  });

  it('encrypts the same secret differently each time', async () => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    const first = readFileSync(paths(path).store, 'utf8');
    await keychain.set('A_KEY', VALUE);
    expect(readFileSync(paths(path).store, 'utf8')).not.toBe(first);
  });

  it.each(['iv', 'tag', 'data'])('detects a changed %s and does not overwrite the file', async (field) => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    const { store } = paths(path);
    const envelope = JSON.parse(readFileSync(store, 'utf8')) as Record<string, string>;
    const bytes = Buffer.from(envelope[field] ?? '', 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    const changed = JSON.stringify({ ...envelope, [field]: bytes.toString('base64') });
    writeFileSync(store, changed);
    await expect(keychain.get('A_KEY')).rejects.toThrow('cannot decrypt');
    await expect(keychain.set('B_KEY', VALUE)).rejects.toThrow('cannot decrypt');
    expect(readFileSync(store, 'utf8')).toBe(changed);
  });

  it('refuses a shortened authentication tag', async () => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    const { store } = paths(path);
    const envelope = JSON.parse(readFileSync(store, 'utf8')) as { tag: string };
    writeFileSync(store, JSON.stringify({ ...envelope, tag: Buffer.from(envelope.tag, 'base64').subarray(0, 4).toString('base64') }));
    await expect(keychain.get('A_KEY')).rejects.toThrow('cannot decrypt');
  });

  it('does not replace a lost key while secrets still need it', async () => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    const { key } = paths(path);
    rmSync(key);
    await expect(keychain.get('A_KEY')).rejects.toThrow('is missing');
    await expect(keychain.set('B_KEY', VALUE)).rejects.toThrow('is missing');
    expect(existsSync(key)).toBe(false);
  });

  it.each(['directory', 'key', 'store'] as const)('refuses a %s that other users can read', async (which) => {
    const { path } = makeHome();
    const keychain = new EncryptedFileKeychain(path);
    await keychain.set('A_KEY', VALUE);
    allowOtherReaders(paths(path)[which], which === 'directory' ? 0o755 : 0o644);
    await expect(keychain.get('A_KEY')).rejects.toThrow('is open to other users');
  });

  it.each(['directory', 'key', 'store'] as const)('gives a command that makes the %s private again, whatever the path has in it', async (which) => {
    const home = join(makeHome().path, "it's $HOME; two words [1] \u00e9");
    const keychain = new EncryptedFileKeychain(home);
    await keychain.set('A_KEY', VALUE);
    allowOtherReaders(paths(home)[which], which === 'directory' ? 0o755 : 0o644);
    const message = await keychain.get('A_KEY').then(String, (error: Error) => error.message);
    const command = message.split('run: ')[1] ?? 'false';
    if (process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]);
    else execFileSync('sh', ['-c', command]);
    expect(await keychain.get('A_KEY')).toBe(VALUE);
  });
});

describe('secret-tool', () => {
  it('gets a secret on stdin and never as an argument', async () => {
    const { calls, run } = fakeSecretTool();
    const keychain = new SecretServiceKeychain('/home/one', run);
    await keychain.set('A_KEY', VALUE);
    await keychain.get('A_KEY');
    await keychain.list();
    await keychain.delete('A_KEY');
    expect(calls.map(({ args }) => args[0])).toEqual(['store', 'lookup', 'search', 'clear']);
    expect(calls.map(({ input }) => input)).toEqual([VALUE, '', '', '']);
    expect(JSON.stringify(calls.map(({ args }) => args))).not.toContain(VALUE);
  });

  it('keeps the secrets of two daemon homes apart', async () => {
    const { run } = fakeSecretTool();
    const [one, two] = [new SecretServiceKeychain('/home/one', run), new SecretServiceKeychain('/home/two', run)];
    await one.set('A_KEY', VALUE);
    expect(await two.get('A_KEY')).toBeNull();
    expect(await two.list()).toEqual([]);
  });

  it('reports a failure instead of a missing secret', async () => {
    const keychain = new SecretServiceKeychain('/home/one', answers({ code: 1, stderr: 'secret-tool: the bus is gone\n' }));
    const actions = [keychain.get('A_KEY'), keychain.set('A_KEY', VALUE), keychain.delete('A_KEY'), keychain.list()];
    for (const result of await Promise.allSettled(actions)) expect(String(result.status === 'rejected' && result.reason)).toContain('the bus is gone');
  });

  it('does not accept a value that secret-tool would drop', async () => {
    const { calls, run } = fakeSecretTool();
    const keychain = new SecretServiceKeychain('/home/one', run);
    await keychain.set('A_KEY', 'x'.repeat(8_191));
    await expect(keychain.set('A_KEY', 'é'.repeat(4_096))).rejects.toThrow('longer than 8191 bytes');
    expect(calls).toHaveLength(1);
    const dropped = new SecretServiceKeychain('/home/one', answers({ stderr: 'secret-tool: password is too long\n' }));
    await expect(dropped.set('A_KEY', VALUE)).rejects.toThrow('password is too long');
  });

  const install = (home: string, script: string, windowsScript: string) => {
    const bin = join(home, 'bin');
    mkdirSync(bin);
    if (process.platform === 'win32') {
      copyFileSync(process.execPath, join(bin, 'secret-tool.exe'));
      vi.stubEnv('PATH', bin);
      return ['-e', windowsScript];
    }
    writeFileSync(join(bin, 'secret-tool'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    return [];
  };

  it('runs the program with the secret on stdin and without the environment of the daemon', async () => {
    const { path } = makeHome();
    const args = install(path, 'printf "%s|" "$@"; cat; env >&2; exit 3', `
      process.stdout.write(process.argv.slice(1).join('|') + '|');
      process.stdin.pipe(process.stdout);
      for (const key of Object.keys(process.env)) console.error(key + '=');
      process.exitCode = 3;
    `);
    vi.stubEnv('OPENAI_API_KEY', OTHER);
    const { code, stdout, stderr } = await secretToolRunner(path)([...args, 'store', 'two words'], { input: VALUE, timeoutMs: 10_000 });
    expect({ code, stdout }).toEqual({ code: 3, stdout: `store|two words|${VALUE}` });
    expect(stderr).toContain('PATH=');
    expect(stderr).not.toContain('OPENAI_API_KEY');
  });

  it('stops a program that hangs', async () => {
    const { path } = makeHome();
    const args = install(path, 'sleep 60', 'setTimeout(() => {}, 60_000)');
    await expect(secretToolRunner(path)([...args, 'lookup'], { input: '', timeoutMs: 200 })).rejects.toThrow('did not finish in 0.2 seconds');
  });
});

describe('openKeychain', () => {
  it('prefers the Secret Service when it can store, and leaves nothing in it', async () => {
    const { items, run } = fakeSecretTool();
    const keychain = await openKeychain({ home: makeHome().path, run });
    expect(keychain.kind).toBe('secret-service');
    expect(items.size).toBe(0);
  });

  it.each([
    { reason: 'there is no session bus', run: answers({ code: 1, stderr: 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY\n' }) },
    {
      reason: 'the keyring answers a lookup but cannot store',
      run: async ([action]: string[]) => ({ code: 1, stdout: '', stderr: action === 'store' ? 'secret-tool: Object does not exist at path' : '' }),
    },
    { reason: 'secret-tool hangs', run: fails('secret-tool lookup did not finish in 5 seconds') },
  ])('falls back to the encrypted file when $reason', async ({ run }) => {
    expect((await openKeychain({ home: makeHome().path, run })).kind).toBe('encrypted-file');
  });

  it('falls back to the encrypted file when secret-tool is not installed', async () => {
    const { path } = makeHome();
    vi.stubEnv('PATH', join(path, 'empty'));
    expect((await openKeychain({ home: path })).kind).toBe('encrypted-file');
  });

  it('uses the backend it is told to use without a check', async () => {
    const { calls, run } = fakeSecretTool();
    const { path } = makeHome();
    expect((await openKeychain({ home: path, backend: 'encrypted-file', run })).kind).toBe('encrypted-file');
    expect((await openKeychain({ home: path, backend: 'secret-service', run: fails('no bus') })).kind).toBe('secret-service');
    expect(calls).toEqual([]);
  });

  it('stays with the encrypted file when the Secret Service comes back', async () => {
    const { path } = makeHome();
    await (await openKeychain({ home: path, run: fails('no bus') })).set('A_KEY', VALUE);
    const later = await openKeychain({ home: path, run: fakeSecretTool().run });
    expect(await later.get('A_KEY')).toBe(VALUE);
  });

  it('reports that the Secret Service is gone when it has the secrets, and finds them when it is back', async () => {
    const { path } = makeHome();
    const { run } = fakeSecretTool();
    await (await openKeychain({ home: path, run })).set('A_KEY', VALUE);
    await expect(openKeychain({ home: path, run: fails('no bus') })).rejects.toThrow('the saved secrets are in the Secret Service, which is not available: no bus');
    expect(await (await openKeychain({ home: path, run })).get('A_KEY')).toBe(VALUE);
  });
});

describe('sharedKeychain', () => {
  it('finds the secrets of every user after a restart, when the keyring was unlocked between two of them', async () => {
    const { path } = makeHome();
    const unlocked = fakeSecretTool().run;
    let run = fails('the keyring is locked');
    const open = sharedKeychain({ home: path, run: (...call) => run(...call) });
    const first = await open();
    run = unlocked;
    await (await open()).set('B_KEY', OTHER);
    await first.set('A_KEY', VALUE);
    const restarted = await openKeychain({ home: path, run });
    expect(await restarted.get('A_KEY')).toBe(VALUE);
    expect(await restarted.get('B_KEY')).toBe(OTHER);
  });

  it('opens again after it could not open', async () => {
    const { path } = makeHome();
    const { run: unlocked } = fakeSecretTool();
    await (await openKeychain({ home: path, run: unlocked })).set('A_KEY', VALUE);
    let run = fails('the keyring is locked');
    const open = sharedKeychain({ home: path, run: (...call) => run(...call) });
    await expect(open()).rejects.toThrow('the keyring is locked');
    run = unlocked;
    expect(await (await open()).get('A_KEY')).toBe(VALUE);
  });
});
