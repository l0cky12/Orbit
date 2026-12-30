import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isProgram } from '../cli-runner.js';
import { chromiumProfile } from '../config.js';
import { errorMessage, type Logger } from '../logger.js';
import { kill, ownerEnv } from '../process.js';
import { trustedCAs } from '../trusted-ca.js';
import { connectCdp, type Cdp } from './cdp.js';
import { startPublicProxy, type ProxyRoute } from './proxy.js';

const DESKTOP = ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome'];
const SHELL = 'chrome-headless-shell';
const ANSWER_MS = 20_000;
const EXIT_GRACE_MS = 3_000;
const STDERR_KEPT = 20_000;
const REASON_LENGTH = 2_000;

export function findChromium(configured: string | undefined, preferDesktop = false): string | null {
  if (configured !== undefined) return isProgram(configured) ? configured : null;
  const folders = (process.env.PATH ?? '').split(delimiter).filter((folder) => folder !== '');
  // Headless shell uses about half the memory. A page that needs an ordinary browser needs full Chromium.
  const programs = preferDesktop ? [...DESKTOP, SHELL] : [SHELL, ...DESKTOP];
  return programs.flatMap((name) => folders.map((folder) => join(folder, process.platform === 'win32' ? name + '.exe' : name))).find(isProgram) ?? null;
}

export const browserFlags = (profile: string, proxy: string) => [
  `--user-data-dir=${profile}`,
  `--proxy-server=${proxy}`,
  // Without this, Chromium goes around the proxy for addresses on this computer.
  '--proxy-bypass-list=<-loopback>',
  // Headless shell knows only the first name, and full Chromium only the second.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--window-size=1280,900',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-extensions',
  '--disable-sync',
  '--mute-audio',
];

export type ChromiumOptions = { program: string; args: string[]; home: string; logger: Logger; isAllowed: (address: string) => boolean; route?: ProxyRoute };
export type Chromium = Pick<Cdp, 'send' | 'onEvent'> & { exited: Promise<void>; close(): Promise<void> };
/** Another folder for the profile, which `keep` leaves in place for the next launch. */
/** `window` has the variables of the screen that shows it. */
type Session = {
  profile: string; keep: boolean; isOrdinary?: boolean; window?: Record<string, string>; flags?: string[];
  isolate?: () => Promise<{ program: string; args: string[]; env: Record<string, string> }>;
};

const removeProfile = (profile: string) =>
  rm(profile, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 8 : 3 });
export const removeChromiumProfile = (home: string) => removeProfile(chromiumProfile(home));

/** Keep a signed-in Chrome profile on the same desktop keyring across launches. */
export function keyringEnvironment() {
  const { XDG_RUNTIME_DIR, XDG_CURRENT_DESKTOP, DBUS_SESSION_BUS_ADDRESS } = process.env;
  return { XDG_RUNTIME_DIR, XDG_CURRENT_DESKTOP, DBUS_SESSION_BUS_ADDRESS };
}

/** For a window that the user sees. */
export function desktopEnvironment() {
  const { DISPLAY, WAYLAND_DISPLAY, XAUTHORITY } = process.env;
  return { ...keyringEnvironment(), DISPLAY, WAYLAND_DISPLAY, XAUTHORITY };
}

/** The ordinary Chrome, but it draws to no screen, so the user sees no window. With `--headless`, Chrome calls itself HeadlessChrome. */
const SCREENLESS = ['--ozone-platform=headless', '--no-startup-window'];

export async function launchChromium({ program, args, home, logger, isAllowed, route }: ChromiumOptions, session?: Session): Promise<Chromium> {
  const profile = session?.profile ?? chromiumProfile(home);
  if (!session?.keep) await removeProfile(profile);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  let launch;
  let proxy: Awaited<ReturnType<typeof startPublicProxy>>;
  try {
    if (!session?.keep) installCAs(profile, trustedCAs(home));
    launch = await session?.isolate?.() ?? { program, args, env: {} };
    proxy = await startPublicProxy(isAllowed, route);
  } catch (error) {
    if (!session?.keep) await removeProfile(profile);
    throw error;
  }
  const look = session?.window ? ['--no-startup-window'] : session?.isOrdinary ? SCREENLESS : ['--headless'];
  const flags = [...look, '--remote-debugging-pipe', ...browserFlags(profile, proxy.url), ...session?.flags ?? []];
  const child = spawn(launch.program, [...launch.args, ...flags], {
    cwd: profile,
    env: {
      ...(session?.isOrdinary || session?.keep ? keyringEnvironment() : {}), ...session?.window, ...launch.env,
      PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8', ...ownerEnv(home, 'browser'),
    },
    // Chromium stops by itself when the pipe closes, so none is left behind if agentd is killed.
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  const [, , complaints, input, output] = child.stdio as [null, null, Readable, Writable, Readable];
  const cdp = connectCdp(input, output);
  let stderr = '';
  complaints.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-STDERR_KEPT)));

  const killAll = () => {
    if (process.platform === 'win32') child.kill('SIGKILL');
    else if (child.pid !== undefined) kill(-child.pid);
  };
  if (process.platform !== 'win32') child.once('exit', killAll);
  const exited = new Promise<Error>((resolve) => {
    child.once('error', (error) => resolve(new Error(`Chromium could not start: ${error.message}`)));
    child.once('close', () => resolve(new Error(`Chromium stopped. ${reasonIn(stderr)}`)));
  }).then(async (reason) => {
    proxy.close();
    cdp.fail(reason);
    try {
      if (!session?.keep) await removeProfile(profile);
    } catch (error) {
      logger.error('could not remove the Chromium profile', { error: errorMessage(error) });
    }
  });

  return {
    /** A page may be slow to answer. When Chromium itself is, it is stuck, and killing it ends every call that waits. */
    send: (method, params, sessionId) => {
      if (sessionId !== undefined) return cdp.send(method, params, sessionId);
      const deadline = setTimeout(killAll, ANSWER_MS);
      return cdp.send<never>(method, params).finally(() => clearTimeout(deadline));
    },
    onEvent: cdp.onEvent,
    exited,
    close: async () => {
      const deadline = setTimeout(killAll, EXIT_GRACE_MS);
      input.end();
      await exited;
      clearTimeout(deadline);
    },
  };
}

export function installCAs(profile: string, certs: string[]): void {
  if (certs.length === 0) return;
  const database = join(profile, '.pki', 'nssdb');
  mkdirSync(database, { recursive: true, mode: 0o700 });
  const options = { env: { PATH: process.env.PATH, HOME: profile }, timeout: 5_000 };
  execFileSync('certutil', ['-N', '-d', `sql:${database}`, '--empty-password'], options);
  for (const [index, input] of certs.entries()) {
    execFileSync('certutil', ['-A', '-d', `sql:${database}`, '-n', `Skydocked CA ${index + 1}`, '-t', 'C,,'], { ...options, input });
  }
}

/** A long stack trace follows the line that says why. */
function reasonIn(output: string): string {
  const why = /:FATAL:\S* (.+)/.exec(output)?.[1];
  return why ? `It said: ${why.slice(0, REASON_LENGTH)}` : `Its last output was:\n${output.trim().slice(-REASON_LENGTH) || '(none)'}`;
}
