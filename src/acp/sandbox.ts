import { chmodSync, closeSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { SYSTEM_SETTINGS, topLevelFolders } from '../sandbox.js';

const ROOT = '/skydocked';
const HOME = `${ROOT}/home`;
const WORK = `${ROOT}/work`;
const CALL = `${ROOT}/call`;
const NODE = `${ROOT}/node/node`;
const LINKS = 'links';
/** Some agents show a sign-in page only on a computer with a display. Nothing answers under this name. */
const NO_DISPLAY = 'none';
const MOST_LINKS = 65_536;

/** They lead to programs and sign-ins of the user, which the sandbox keeps away. */
const DROPPED = ['AGENTD_OWNER', 'DBUS_SESSION_BUS_ADDRESS', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_DIRS', 'XDG_DATA_DIRS', 'TMPDIR'];

export type Program = { directory?: string | undefined; folder: string; file: string; isScript: boolean; args: string[]; env: Record<string, string> };

/**
 * An agent sees the system, its own program, an empty work folder and the profile of its account. It does not see the home folder,
 * the workspace or agentd. It has the network, because its models are there. A key goes into the environment of the process, because other users can read arguments.
 */
export function sandboxed({ folder, file, isScript, args, env, directory }: Program, call: string, profile: string | undefined): string[] {
  mkdirSync(join(call, 'bin'), { recursive: true });
  // Agents open the sign-in page with this program. Here it only writes the link down.
  const opener = join(call, 'bin', 'xdg-open');
  writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$1" >> ${CALL}/${LINKS}\n`);
  chmodSync(opener, 0o755);
  writeFileSync(join(call, LINKS), '');
  // Node finds the other modules of a script only through a folder with this name.
  const shown = `${ROOT}/agent/${basename(folder) === 'node_modules' ? 'node_modules' : 'program'}`;
  const inside = join(shown, relative(folder, file));
  const variables = { ...env, HOME, BROWSER: `${CALL}/bin/xdg-open`, WAYLAND_DISPLAY: NO_DISPLAY, PATH: `${CALL}/bin:${ROOT}/node:${shown}/.bin:/usr/bin:/bin` };
  return [
    ...['--unshare-user', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session', '--cap-drop', 'ALL'],
    ...['--ro-bind', '/usr', '/usr', ...topLevelFolders()],
    ...SYSTEM_SETTINGS.flatMap((path) => ['--ro-bind-try', path, path]),
    ...['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', workFolder(directory)],
    ...(profile === undefined ? ['--tmpfs', HOME] : ['--bind', profile, HOME]),
    // The agent can write into the one file, and cannot put a link or a pipe in its place.
    ...['--ro-bind', call, CALL, '--bind', join(call, LINKS), `${CALL}/${LINKS}`, '--ro-bind', folder, shown, '--ro-bind', process.execPath, NODE],
    ...DROPPED.flatMap((name) => ['--unsetenv', name]),
    ...Object.entries(variables).flatMap(([name, value]) => ['--setenv', name, value]),
    ...['--chdir', workFolder(directory), '--', ...(isScript ? [NODE] : []), inside, ...args],
  ];
}

export const workFolder = (directory?: string) => directory ? join(WORK, directory) : WORK;

/** The links that the agent tried to open. */
export function openedLinks(call: string): string {
  const start = Buffer.alloc(MOST_LINKS);
  const file = openSync(join(call, LINKS), 'r');
  try {
    return start.toString('utf8', 0, readSync(file, start));
  } finally {
    closeSync(file);
  }
}
