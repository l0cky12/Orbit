import { lstatSync, readlinkSync } from 'node:fs';

const TOP_LEVEL_FOLDERS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32'];
const SYSTEM_SETTINGS = [
  'alternatives', 'ca-certificates', 'group', 'host.conf', 'hosts', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime',
  'nsswitch.conf', 'passwd', 'pki/tls/certs', 'pki/ca-trust', 'protocols', 'resolv.conf', 'services', 'ssl/cert.pem', 'ssl/certs', 'ssl/openssl.cnf',
].map((name) => `/etc/${name}`);

export type Sandbox = { home: string; workspace: string; cwd: string; env: Record<string, string> };

function topLevelFolder(path: string): string[] {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return [];
  return stats.isSymbolicLink() ? ['--symlink', readlinkSync(path), path] : ['--ro-bind', path, path];
}

export function sandboxOptions({ home, workspace, cwd, env }: Sandbox): string {
  const options = [
    ...['--unshare-user', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--cap-drop', 'ALL'],
    ...['--ro-bind', '/usr', '/usr', ...TOP_LEVEL_FOLDERS.flatMap(topLevelFolder)],
    ...SYSTEM_SETTINGS.flatMap((path) => ['--ro-bind-try', path, path]),
    ...['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp'],
    ...['--tmpfs', home, '--bind', workspace, workspace, '--remount-ro', home, '--remount-ro', '/'],
    ...['--chdir', cwd, '--clearenv', ...Object.entries(env).flatMap(([name, value]) => ['--setenv', name, value])],
  ];
  if (options.some((option) => option.includes('\0'))) throw new Error('a path or an environment variable contains a null character');
  return options.map((option) => `${option}\0`).join('');
}
