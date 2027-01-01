import { lstatSync, readlinkSync } from 'node:fs';

const TOP_LEVEL_FOLDERS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32'];
export const SYSTEM_SETTINGS = [
  'alternatives', 'ca-certificates', 'group', 'host.conf', 'hosts', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime',
  'nsswitch.conf', 'passwd', 'pki/tls/certs', 'pki/ca-trust', 'protocols', 'resolv.conf', 'services', 'ssl/cert.pem', 'ssl/certs', 'ssl/openssl.cnf',
].map((name) => `/etc/${name}`);

const NULL_IN_OPTIONS = 'a path or an environment variable contains a null character';

export const topLevelFolders = () => TOP_LEVEL_FOLDERS.flatMap(topLevelFolder);

/** Where a command finds the workspace on Windows. Only the programs of that command see the drive. */
export const WINDOWS_WORKSPACE = 'W:\\';

export type Sandbox = { home: string; workspace: string; cwd: string; env: Record<string, string>; network?: boolean; proxySocket?: string };

export const LIMITED_SCOPE = [
  ...['systemd-run', '--user', '--scope', '--quiet', '--collect'],
  ...['MemoryMax=50%', 'MemorySwapMax=0', 'TasksMax=1024'].flatMap((limit) => ['--property', limit]),
  '--',
];

function topLevelFolder(path: string): string[] {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return [];
  return stats.isSymbolicLink() ? ['--symlink', readlinkSync(path), path] : ['--ro-bind', path, path];
}

export const COMMAND_PROXY_NODE = '/tmp/skydocked-command-node';
export const COMMAND_PROXY_PATH = '/tmp/skydocked-command-egress.sock';
export const COMMAND_CA_PATH = '/etc/skydocked-command-ca.pem';

export function sandboxOptions({ home, workspace, cwd, env, network = false, proxySocket }: Sandbox, caBundle?: string): string {
  const options = [
    ...['--unshare-user', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--cap-drop', 'ALL'],
    ...(network && !proxySocket ? [] : ['--unshare-net']),
    ...['--ro-bind', '/usr', '/usr', ...topLevelFolders()],
    ...SYSTEM_SETTINGS.flatMap((path) => ['--ro-bind-try', path, path]),
    ...['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp'],
    ...['--tmpfs', home, '--bind', workspace, workspace, '--remount-ro', home],
    ...(proxySocket ? ['--ro-bind', proxySocket, COMMAND_PROXY_PATH, '--ro-bind', process.execPath, COMMAND_PROXY_NODE] : []),
    ...(caBundle === undefined ? [] : ['--ro-bind', caBundle, COMMAND_CA_PATH]),
    '--remount-ro', '/',
    ...['--chdir', cwd, '--clearenv', ...Object.entries(env).flatMap(([name, value]) => ['--setenv', name, value])],
  ];
  if (options.some((option) => option.includes('\0'))) throw new Error(NULL_IN_OPTIONS);
  return options.map((option) => `${option}\0`).join('');
}

const isNull = (word: string) => word.includes('\0');

export function checkWords(program: string, args: string[], env: Record<string, string>) {
  if ([program, ...args].some(isNull)) throw new Error('the program or an argument contains a null character');
  if (program.startsWith('-')) throw new Error('the name of a program cannot start with "-": write its path instead');
  if (Object.entries(env).flat().some(isNull)) throw new Error(NULL_IN_OPTIONS);
}

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

export const READY_FD = 4;
export const REPORT_READY = `echo >&${READY_FD}; exec ${READY_FD}>&-\n`;

export function programScript(program: string, args: string[], env: Record<string, string>): string {
  const words = [program, ...args];
  checkWords(program, args, env);
  const variables = Object.entries(env).map(([name, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`a shell cannot set the environment variable ${JSON.stringify(name)}`);
    return `export ${name}=${quote(value)}\n`;
  });
  return `${variables.join('')}exec ${words.map(quote).join(' ')} </dev/null\n`;
}
