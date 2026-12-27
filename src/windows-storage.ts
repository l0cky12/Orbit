import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const windowsHelper = fileURLToPath(new URL('../dist/orbit-storage.exe', import.meta.url));

type StorageRequest =
  | { action: 'secure' | 'check' | 'secureFiles' }
  | { action: 'publishBackup'; destination: string }
  | { action: 'protect'; key: Buffer; secure: boolean }
  | { action: 'unprotect'; keyPath: string };

const powershellQuote = (path: string) => `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

export function windowsPrivateStorage(paths: string[], request: StorageRequest): Buffer {
  const payload = {
    paths: paths.map((path) => resolve(path)),
    action: request.action,
    destination: request.action === 'publishBackup' ? resolve(request.destination) : undefined,
    secure: request.action === 'protect' && request.secure,
    key: request.action === 'protect' ? request.key.toString('base64') : undefined,
    keyPath: request.action === 'unprotect' ? resolve(request.keyPath) : undefined,
  };
  const { status, stdout, error } = spawnSync(windowsHelper, { input: JSON.stringify(payload), windowsHide: true, timeout: 10_000 });
  if (error && 'code' in error && error.code === 'ENOENT') throw new Error('Orbit private storage is missing. Reinstall Orbit or run npm run build.');
  if (status === 2) {
    const problem = `${paths.join(', ')} is open to other users, has a different owner or is a link`;
    if (request.action !== 'unprotect') throw new Error(problem);
    const directory = dirname(resolve(request.keyPath));
    throw new Error(`${problem}. To restrict your own keychain in PowerShell, run: & ${powershellQuote(windowsHelper)} repair-keychain ${powershellQuote(directory)}`);
  }
  if (status !== 0) throw new Error(`Windows private storage failed to ${request.action} ${paths.join(', ')}`);
  return stdout;
}

export async function windowsDirectoryGuard() {
  const child = spawn(windowsHelper, ['hold-directories'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  await once(child, 'spawn');
  child.stdin.on('error', () => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  return {
    async hold(paths: string[]) {
      child.stdin.write(JSON.stringify(paths) + '\n');
      const reply = await replies.next();
      if (reply.done) throw new Error('Windows could not hold the workspace directory open');
      return reply.value === 'true';
    },
    async [Symbol.asyncDispose]() {
      child.stdin.end();
      await closed;
    },
  };
}
