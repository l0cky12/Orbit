import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type StorageRequest =
  | { action: 'secure' | 'check' | 'secureFiles' }
  | { action: 'publishBackup'; destination: string }
  | { action: 'protect'; key: Buffer; secure: boolean }
  | { action: 'unprotect'; keyPath: string };

const powershellQuote = (path: string) => `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

export function windowsPrivateStorage(paths: string[], request: StorageRequest): Buffer {
  const program = fileURLToPath(new URL('../dist/orbit-storage.exe', import.meta.url));
  const payload = {
    paths: paths.map((path) => resolve(path)),
    action: request.action,
    destination: request.action === 'publishBackup' ? resolve(request.destination) : undefined,
    secure: request.action === 'protect' && request.secure,
    key: request.action === 'protect' ? request.key.toString('base64') : undefined,
    keyPath: request.action === 'unprotect' ? resolve(request.keyPath) : undefined,
  };
  const { status, stdout, error } = spawnSync(program, { input: JSON.stringify(payload), windowsHide: true, timeout: 10_000 });
  if (error && 'code' in error && error.code === 'ENOENT') throw new Error('Orbit private storage is missing. Reinstall Orbit or run npm run build.');
  if (status === 2) {
    const problem = `${paths.join(', ')} is open to other users, has a different owner or is a link`;
    if (request.action !== 'unprotect') throw new Error(problem);
    const directory = dirname(resolve(request.keyPath));
    throw new Error(`${problem}. To restrict your own keychain in PowerShell, run: & ${powershellQuote(program)} repair-keychain ${powershellQuote(directory)}`);
  }
  if (status !== 0) throw new Error(`Windows private storage failed to ${request.action} ${paths.join(', ')}`);
  return stdout;
}
