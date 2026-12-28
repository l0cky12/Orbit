import { execFileSync } from 'node:child_process';

const storage = process.argv[2] === 'storage';
const windows = process.platform === 'win32';
if (!storage || windows) {
  const name = storage ? 'orbit-storage' : 'orbit-tailnet';
  const output = '../../dist/' + name + (windows ? '.exe' : '');
  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', output, storage ? './cmd/orbit-storage' : '.'], {
    cwd: 'sidecar/tailnet',
    env: { ...process.env, CGO_ENABLED: '0' },
    stdio: 'inherit',
  });
}
