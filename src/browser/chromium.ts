import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isProgram } from '../cli-runner.js';
import { chromiumProfile } from '../config.js';
import { errorMessage, type Logger } from '../logger.js';
import { kill, ownerEnv } from '../process.js';
import { connectCdp, type Cdp } from './cdp.js';
import { startPublicProxy } from './proxy.js';

/** Headless shell first: it needs about half the memory of full Chromium. */
const PROGRAMS = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome'];
const ANSWER_MS = 20_000;
const EXIT_GRACE_MS = 3_000;
const STDERR_KEPT = 20_000;
const REASON_LENGTH = 2_000;

export function findChromium(configured: string | undefined): string | null {
  if (configured !== undefined) return isProgram(configured) ? configured : null;
  const folders = (process.env.PATH ?? '').split(delimiter).filter((folder) => folder !== '');
  return PROGRAMS.flatMap((name) => folders.map((folder) => join(folder, process.platform === 'win32' ? name + '.exe' : name))).find(isProgram) ?? null;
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

export type ChromiumOptions = { program: string; args: string[]; home: string; logger: Logger; isAllowed: (address: string) => boolean };
export type Chromium = Pick<Cdp, 'send' | 'onEvent'> & { exited: Promise<void>; close(): Promise<void> };

export const removeChromiumProfile = (home: string) =>
  rm(chromiumProfile(home), { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 8 : 3 });

export async function launchChromium({ program, args, home, logger, isAllowed }: ChromiumOptions): Promise<Chromium> {
  const profile = chromiumProfile(home);
  await removeChromiumProfile(home);
  mkdirSync(profile, { mode: 0o700 });
  const proxy = await startPublicProxy(isAllowed);
  const child = spawn(program, [...args, ...flags(profile, proxy.url)], {
    cwd: profile,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8', ...ownerEnv(home, 'browser') },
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
      await removeChromiumProfile(home);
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

/** A long stack trace follows the line that says why. */
function reasonIn(output: string): string {
  const why = /:FATAL:\S* (.+)/.exec(output)?.[1];
  return why ? `It said: ${why.slice(0, REASON_LENGTH)}` : `Its last output was:\n${output.trim().slice(-REASON_LENGTH) || '(none)'}`;
}
