import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseHostAddress } from './address.js';
import { DockerHost } from './docker-host.js';
import { DockerHostProvider } from './docker-provider.js';
import type { Platform } from './types.js';

type Detection = { platform: Platform; address: string; available: boolean; detail: string };
const execute = promisify(execFile);

async function installed(platform: 'hv' | 'vb', file: string, args: string[]): Promise<Detection[]> {
  try {
    const { stdout } = await execute(file, args, { timeout: 5_000, windowsHide: true, maxBuffer: 8192 });
    return [{ platform, address: 'local', available: true, detail: platform === 'hv' ? 'Hyper-V management is available' : `VirtualBox ${stdout.trim()}` }];
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return [{ platform, address: 'local', available: false, detail: platform === 'hv' ? 'Check Hyper-V installation and administrator access.' : 'Cannot run VBoxManage. Check VirtualBox installation.' }];
  }
}

async function docker(address: string, home: string): Promise<Detection[]> {
  const parsed = parseHostAddress(address);
  if (!parsed || parsed.kind !== 'unix' || (process.platform !== 'win32' && !existsSync(parsed.path))) return [];
  const provider = new DockerHostProvider(new DockerHost(parsed, home));
  try {
    const health = await provider.health();
    return [{ platform: 'docker', address, available: true, detail: `Docker ${health.engine}${health.hasImage ? '' : ' · Image required'}` }];
  } catch {
    return [{ platform: 'docker', address, available: false, detail: 'Start Docker and check socket permissions.' }];
  } finally {
    provider.close();
  }
}

/** Only probe installed local tools and known local sockets. Never scan the network or attach a host. */
export async function discover(home: string): Promise<Detection[]> {
  const windows = process.platform === 'win32';
  const sockets = windows ? ['npipe:////./pipe/docker_engine'] : [
    'unix:///var/run/docker.sock',
    `unix://${join(homedir(), '.docker', 'desktop', 'docker.sock')}`,
    `unix://${join(homedir(), '.docker', 'run', 'docker.sock')}`,
    ...(process.env.XDG_RUNTIME_DIR ? [`unix://${join(process.env.XDG_RUNTIME_DIR, 'docker.sock')}`] : []),
  ];
  const vbox = windows ? join(process.env.VBOX_MSI_INSTALL_PATH ?? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Oracle', 'VirtualBox'), 'VBoxManage.exe') : 'VBoxManage';
  return (await Promise.all([
    ...sockets.map((address) => docker(address, home)),
    installed('vb', vbox, ['--version']),
    ...(windows ? [installed('hv', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; Get-VMHost | Select-Object -ExpandProperty Name"])] : []),
  ])).flat();
}
