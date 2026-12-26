import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type StorageRequest =
  | { action: 'secure' | 'check' | 'secureFiles' }
  | { action: 'publishBackup'; destination: string }
  | { action: 'protect'; key: Buffer; secure: boolean }
  | { action: 'unprotect'; keyPath: string };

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
  if (status === 2) throw new Error(`${paths.join(', ')} is open to other users, has a different owner or is a link`);
  if (status !== 0) throw new Error(`Windows private storage failed to ${request.action} ${paths.join(', ')}`);
  return stdout;
}
