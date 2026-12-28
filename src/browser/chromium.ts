import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isProgram } from '../cli-runner.js';
import { chromiumProfile } from '../config.js';
import { kill, ownerEnv } from '../process.js';
import { trustedCAs } from '../trusted-ca.js';
import { connectCdp, type Cdp } from './cdp.js';
import { startPublicProxy, type ProxyRoute } from './proxy.js';

/** Headless shell first: it needs about half the memory of full Chromium. */
const PROGRAMS = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome'];
const ANSWER_MS = 20_000;
const EXIT_GRACE_MS = 3_000;
const STDERR_KEPT = 20_000;
const REASON_LENGTH = 2_000;

export function findChromium(configured: string | undefined): string | null {
  if (configured !== undefined) return isProgram(configured) ? configured : null;
  const folders = (process.env.PATH ?? '').split(delimiter).filter((folder) => folder !== '');
  return PROGRAMS.flatMap((name) => folders.map((folder) => join(folder, name))).find(isProgram) ?? null;
}

const flags = (profile: string, proxy: string) => [
  '--headless',
  '--remote-debugging-pipe',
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

export type ChromiumOptions = { program: string; home: string; isAllowed: (address: string) => boolean; route?: ProxyRoute };
export type Chromium = Pick<Cdp, 'send' | 'onEvent'> & { exited: Promise<void>; close(): Promise<void> };

export async function launchChromium({ program, home, isAllowed, route }: ChromiumOptions): Promise<Chromium> {
  const profile = chromiumProfile(home);
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { mode: 0o700 });
  let proxy: Awaited<ReturnType<typeof startPublicProxy>>;
  try {
    installCAs(profile, trustedCAs(home));
    proxy = await startPublicProxy(isAllowed, route);
  } catch (error) {
    rmSync(profile, { recursive: true, force: true });
    throw error;
  }
  const child = spawn(program, flags(profile, proxy.url), {
    cwd: profile,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8', ...ownerEnv(home, 'browser') },
    // Chromium stops by itself when the pipe closes, so none is left behind if agentd is killed.
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    detached: true,
  });
  const [, , complaints, input, output] = child.stdio as [null, null, Readable, Writable, Readable];
  const cdp = connectCdp(input, output);
  let stderr = '';
  complaints.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-STDERR_KEPT)));

  const killAll = () => {
    if (child.pid !== undefined) kill(-child.pid);
  };
  const exited = new Promise<void>((resolve) => {
    const finish = (reason: string) => {
      proxy.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
      cdp.fail(new Error(reason));
      resolve();
    };
    child.once('error', (error) => finish(`Chromium could not start: ${error.message}`));
    child.once('exit', killAll);
    child.once('close', () => finish(`Chromium stopped. ${reasonIn(stderr)}`));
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

function installCAs(profile: string, certs: string[]): void {
  if (certs.length === 0) return;
  const database = join(profile, '.pki', 'nssdb');
  mkdirSync(database, { recursive: true, mode: 0o700 });
  const options = { env: { PATH: process.env.PATH, HOME: profile }, timeout: 5_000 };
  execFileSync('certutil', ['-N', '-d', `sql:${database}`, '--empty-password'], options);
  for (const [index, input] of certs.entries()) {
    execFileSync('certutil', ['-A', '-d', `sql:${database}`, '-n', `Orbit CA ${index + 1}`, '-t', 'C,,'], { ...options, input });
  }
}

/** A long stack trace follows the line that says why. */
function reasonIn(output: string): string {
  const why = /:FATAL:\S* (.+)/.exec(output)?.[1];
  return why ? `It said: ${why.slice(0, REASON_LENGTH)}` : `Its last output was:\n${output.trim().slice(-REASON_LENGTH) || '(none)'}`;
}
